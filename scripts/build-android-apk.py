#!/usr/bin/env python3
"""Build and validate a small, privately signed T3 Code APK.

Builds the Nitro app (apps/mobile-nitro, com.t3tools.nitrotrial) by default;
--app mobile builds the React Native app (apps/mobile, com.t3tools.t3code.preview).

Requires Python 3.12+, git, a JDK (17+), and Android command-line tools.
Downloads the revision's exact Node/pnpm versions into the persistent state directory.

Examples:
  ./scripts/build-android-apk.py --confirm-arm64 'realme P3 Ultra 5G (Dimensity 8350)'
  ./scripts/build-android-apk.py --source . --ref p2code/custom --confirm-arm64 'ARM64 phone'
  ./scripts/build-android-apk.py --tag v0.1.4-nightly.20261028.3824 --abi x86_64

Keep the state directory: it contains your signing identity. A differently signed
APK cannot update an official installation in place. This script never installs
or uninstalls phone apps. The Hermes bundle stays uncompressed so cold start maps it
in place. Native-library compression saves download bytes; Android extracts those
libraries during installation, so installed storage differs. Over-the-air updates are
disabled so a custom build never pulls upstream JavaScript.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import contextlib
import datetime
import filecmp
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import tomllib
import urllib.request
import zipfile

UPSTREAM = 'https://github.com/pingdotgg/t3code.git'
PACKAGE = 'com.t3tools.t3code.preview'
NITRO_PACKAGE = 'com.t3tools.nitrotrial'
PROPERTIES = {
    'android.enableShrinkResourcesInReleaseBuilds': 'true',
    'expo.useLegacyPackaging': 'true',
    'android.enableBundleCompression': 'false',
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(args, cwd=None, env=None, capture=False):
    result = subprocess.run([str(x) for x in args], cwd=cwd, env=env,
                            text=True, stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.PIPE if capture else None)
    if result.returncode:
        if capture:
            print(result.stdout, file=sys.stderr)
            print(result.stderr, file=sys.stderr)
        raise RuntimeError(f'{Path(str(args[0])).name} failed ({result.returncode})')
    return result.stdout.strip() if capture else ''


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def prune_cached_apks(directory, keep):
    for apk in directory.glob('t3code-*.apk'):
        if apk != keep and apk.is_file():
            apk.unlink()
            apk.with_name(apk.name + '.idsig').unlink(missing_ok=True)


def publish_apk(apk, destination, cache_dir):
    with tempfile.NamedTemporaryFile(dir=destination.parent, prefix='.t3code-apk-', delete=False) as staged:
        staged_path = Path(staged.name)
        try:
            with apk.open('rb') as source_file:
                shutil.copyfileobj(source_file, staged)
            staged.close()
            os.replace(staged_path, destination)
        finally:
            staged_path.unlink(missing_ok=True)
    if destination.parent == cache_dir:
        prune_cached_apks(cache_dir, destination)


def send_apk(apk, gradle_apk, destination, cache_dir, target):
    try:
        publish_apk(apk, destination, cache_dir)
        if destination.parent != cache_dir:
            prune_cached_apks(cache_dir, None)
        print(f'APK: {destination}', flush=True)
        if target is None:
            return
        tailscale = 'tailscale'
        if not shutil.which(tailscale) and Path('/usr/local/bin/tailscale').is_file():
            tailscale = '/usr/local/bin/tailscale'
        try:
            run([tailscale, 'file', 'cp', destination, target])
        except Exception:
            print(f'Taildrop failed; APK retained for retry: {destination}', file=sys.stderr)
            raise
        destination.unlink()
    finally:
        gradle_apk.unlink(missing_ok=True)
        apk.unlink(missing_ok=True)


def native_environment(env):
    keys = {'APP_VARIANT', 'NODE_ENV', 'JAVA_HOME', 'MOBILE_VERSION_POLICY',
            'T3_SHOWCASE_CAPTURE_BUILD', 'CMAKE_VERSION', 'CI', 'T3CODE_RELAY_URL'}
    prefixes = ('EXPO_', 'ANDROID_', 'T3CODE_MOBILE_', 'T3CODE_CLERK_',
                'T3CODE_ANDROID_', 'T3CODE_IOS_', 'T3CODE_FEATURE_',
                'VITE_CLERK_', 'VITE_T3CODE_RELAY_', 'ORG_GRADLE_PROJECT_')
    return {key: value for key, value in env.items() if key in keys or key.startswith(prefixes)}


def native_fingerprint(mobile, env):
    # Gradle compiles local modules' Kotlin/C++ directly; iOS plugins/sources never affect Android prebuild.
    ignore = (
        "['android/**', 'ios/**', 'modules/*/ios/**', 'modules/*/android/src/**', "
        "'modules/*/tests/**', 'plugins/withIos*', 'plugins/withShareExtension*', "
        "'plugins/withWidgetLogo*', 'plugins/lib/**']"
    )
    script = (
        "const f = require('expo/fingerprint'); "
        f"f.createFingerprintAsync(process.cwd(), {{ platforms: ['android'], silent: true, ignorePaths: {ignore}, "
        "sourceSkips: f.DEFAULT_SOURCE_SKIPS | f.SourceSkips.ExpoConfigExtraSection })"
        ".then(fp => console.log('T3_NATIVE_FINGERPRINT=' + fp.hash))"
        ".catch(e => { console.error(e); process.exitCode = 1; });"
    )
    output = run(['node', '--eval', script], cwd=mobile, env=env, capture=True)
    match = re.search(r'^T3_NATIVE_FINGERPRINT=([a-f0-9]{40,64})$', output, re.MULTILINE)
    require(match, 'Expo did not return a native fingerprint')
    return match.group(1)


def install_fingerprint(checkout, versions):
    mobile = checkout / 'apps/mobile'
    files = {}
    candidates = [
        checkout / 'pnpm-lock.yaml',
        checkout / 'pnpm-workspace.yaml',
        checkout / 'package.json',
        mobile / 'package.json',
        *sorted((checkout / 'packages').glob('*/package.json')),
    ]
    deps_dir = mobile / 'deps'
    if deps_dir.is_dir():
        candidates.extend(sorted(p for p in deps_dir.iterdir() if p.is_file()))
    # Local file: modules are copied into pnpm's virtual store on install; re-install when their JS/TS or manifests change.
    modules_dir = mobile / 'modules'
    if modules_dir.is_dir():
        for root, dirnames, filenames in os.walk(modules_dir):
            dirnames[:] = sorted(d for d in dirnames if d not in ('android', 'ios', 'build', '.cxx', 'node_modules', 'tests'))
            for filename in sorted(filenames):
                if filename.endswith(('.json', '.ts', '.tsx', '.js', '.jsx', '.cjs', '.mjs')):
                    candidates.append(Path(root) / filename)
    for path in candidates:
        if path.is_file():
            files[str(path.relative_to(checkout))] = file_sha(path)
    return digest({'files': files, 'node': versions['node'], 'pnpm': versions['pnpm']})


def file_sha(path):
    with open(path, 'rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write_json(path, data):
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(data, indent=2) + '\n')
    temporary.replace(path)


def write_if_changed(path, content):
    if path.exists() and path.read_text() == content:
        return False
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(content)
    temporary.replace(path)
    return True


def version_key(tag):
    match = re.fullmatch(r'v(\d+)\.(\d+)\.(\d+)-nightly\.(\d+(?:\.\d+)*)', tag)
    require(match, f'Unexpected nightly tag: {tag}')
    return tuple(int(x) for x in re.findall(r'\d+', tag))


def checkout_source(args, checkout):
    if Path(args.source) == checkout:
        require(args.ref, 'Building in place needs --ref')
        require(not run(['git', 'status', '--porcelain', '--untracked-files=normal'], cwd=checkout, capture=True),
                'Build checkout has changes; preserve/commit them before building')
        sha = run(['git', 'rev-parse', '--verify', f'{args.ref}^{{commit}}'], cwd=checkout, capture=True)
        require(run(['git', 'rev-parse', 'HEAD'], cwd=checkout, capture=True) == sha,
                f'Check out {args.ref} before building in place')
        return {'repository': args.source, 'revision': args.ref, 'tag': None, 'sha': sha}
    if not (checkout / '.git').exists():
        require(not checkout.exists() or not any(checkout.iterdir()), 'Checkout directory is not empty')
        run(['git', 'clone', '--no-checkout', '--no-tags', '--filter=blob:none', args.source, checkout])
    head = run(['git', 'rev-parse', '--verify', 'HEAD'], cwd=checkout, capture=True)
    # A new --no-checkout clone has an empty index; no source files exist yet.
    populated = (checkout / 'package.json').exists()
    if populated:
        require(not run(['git', 'status', '--porcelain', '--untracked-files=normal'], cwd=checkout, capture=True),
                'Build checkout has changes; preserve/commit them before building')
    if args.ref:
        run(['git', 'fetch', '--no-tags', args.source, args.ref], cwd=checkout)
        sha = run(['git', 'rev-parse', 'FETCH_HEAD^{commit}'], cwd=checkout, capture=True)
        source_tag = None
        revision = args.ref
    else:
        if args.tag:
            version_key(args.tag)
            source_tag = args.tag
        else:
            remote = run(['git', 'ls-remote', '--tags', '--refs', args.source, 'v*-nightly.*'], capture=True)
            tags = [row.split('refs/tags/', 1)[1] for row in remote.splitlines()]
            require(tags, 'No upstream nightly tags found')
            source_tag = max(tags, key=version_key)
        # Fetch only the selected versioned tag, never the moving android-nightly tag.
        run(['git', 'fetch', '--no-tags', args.source,
             f'refs/tags/{source_tag}:refs/tags/{source_tag}'], cwd=checkout)
        sha = run(['git', 'rev-parse', f'{source_tag}^{{commit}}'], cwd=checkout, capture=True)
        revision = source_tag
    if head != sha or not populated:
        run(['git', 'checkout', '--detach', sha], cwd=checkout)
    return {'repository': args.source, 'revision': revision, 'tag': source_tag, 'sha': sha}


def pinned_tools(checkout, state, env):
    package = json.loads((checkout / 'package.json').read_text())
    node_version = package['engines']['node']
    require(re.fullmatch(r'\d+\.\d+\.\d+', node_version), 'engines.node must be exact')
    manager = package['packageManager']
    match = re.fullmatch(r'pnpm@(\d+\.\d+\.\d+)(?:\+.+)?', manager)
    require(match, f'Unsupported packageManager: {manager}')
    pnpm_version = match[1]
    system = {'Darwin': 'darwin', 'Linux': 'linux'}.get(platform.system())
    arch = {'arm64': 'arm64', 'aarch64': 'arm64', 'x86_64': 'x64'}.get(platform.machine())
    require(system and arch, 'Supported hosts: native macOS/Linux arm64 or x64')
    node_dir = state / 'tools' / f'node-v{node_version}-{system}-{arch}'
    if not (node_dir / 'bin/node').exists():
        node_dir.parent.mkdir(parents=True, exist_ok=True)
        filename = node_dir.name + '.tar.gz'
        with tempfile.TemporaryDirectory(dir=node_dir.parent) as temp:
            archive = Path(temp) / filename
            base = f'https://nodejs.org/dist/v{node_version}/'
            urllib.request.urlretrieve(base + filename, archive)
            checksums = urllib.request.urlopen(base + 'SHASUMS256.txt').read().decode()
            expected = next(row.split()[0] for row in checksums.splitlines() if row.endswith('  ' + filename))
            require(file_sha(archive) == expected, 'Node checksum mismatch')
            with tarfile.open(archive) as bundle:
                bundle.extractall(temp, filter='data')
            shutil.move(str(Path(temp) / node_dir.name), node_dir)
    pnpm_dir = state / 'tools' / f'pnpm-{pnpm_version}'
    env['PATH'] = str(node_dir / 'bin') + os.pathsep + env['PATH']
    pnpm = pnpm_dir / 'node_modules/.bin/pnpm'
    if not pnpm.exists():
        run([node_dir / 'bin/npm', 'install', '--prefix', pnpm_dir,
             '--no-audit', '--no-fund', f'pnpm@{pnpm_version}'], env=env)
    with open(pnpm, 'rb') as stream:
        placeholder = stream.read(16).startswith(b'# pnpm')
    if placeholder:
        run([node_dir / 'bin/npm', 'rebuild', '--prefix', pnpm_dir, 'pnpm'], env=env)
    env['PATH'] = str(pnpm.parent) + os.pathsep + env['PATH']
    require(run(['node', '--version'], env=env, capture=True) == 'v' + node_version, 'Wrong Node version')
    require(run([pnpm, '--version'], env=env, capture=True) == pnpm_version, 'Wrong pnpm version')
    return pnpm, {'node': node_version, 'pnpm': pnpm_version}


def fill_public_env(checkout):
    path = checkout / '.env'
    existing = path.read_text() if path.exists() else ''
    keys = set(re.findall(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=', existing, re.M))
    aliases = {
        'T3CODE_CLERK_PUBLISHABLE_KEY': {'VITE_CLERK_PUBLISHABLE_KEY', 'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY'},
        'T3CODE_CLERK_JWT_TEMPLATE': {'VITE_CLERK_JWT_TEMPLATE', 'EXPO_PUBLIC_CLERK_JWT_TEMPLATE'},
        'T3CODE_CLERK_CLI_OAUTH_CLIENT_ID': {'VITE_CLERK_CLI_OAUTH_CLIENT_ID'},
        'T3CODE_RELAY_URL': {'VITE_T3CODE_RELAY_URL'},
    }
    additions = []
    for line in (checkout / '.env.example').read_text().splitlines():
        key, separator, _ = line.partition('=')
        if separator and key in aliases and not ({key} | aliases[key]) & keys:
            additions.append(line)
    if additions:
        path.write_text(existing + '\n' + '\n'.join(additions) + '\n')
    os.chmod(path, 0o600)


def _is_preserved_cache_rel(rel_parts):
    if not rel_parts:
        return False
    if rel_parts[0] in ('.gradle', 'build'):
        return True
    return len(rel_parts) >= 2 and rel_parts[0] == 'app' and rel_parts[1] in ('.cxx', 'build')


def _recover_legacy_cache_backup(android, state):
    backup = state / 'native-cache-backup'
    if not backup.exists():
        return
    for name, destination in (('gradle', android / '.gradle'), ('cxx', android / 'app/.cxx')):
        source = backup / name
        if source.exists():
            require(not destination.exists(), f'Ambiguous cache recovery: {source} and {destination}')
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), destination)
    if not any(backup.iterdir()):
        backup.rmdir()


@contextlib.contextmanager
def native_cache_backup(android, state, preserve_build_outputs=True):
    """Preserve Gradle/.cxx/build outputs across Expo prebuild and keep mtimes of unchanged files."""
    _recover_legacy_cache_backup(android, state)
    prev = state / 'android-prev'
    # Recover an interrupted previous prebuild before moving the current android dir aside.
    if prev.exists():
        if android.exists():
            shutil.rmtree(android)
    elif android.exists():
        shutil.move(str(android), str(prev))
    status = {'changed': []}
    try:
        yield status
    except BaseException:
        if prev.exists():
            if android.exists():
                shutil.rmtree(android)
            shutil.move(str(prev), str(android))
        raise
    if not prev.exists():
        status['changed'] = ['<initial>']
        return
    preserved = [Path('.gradle'), Path('app/.cxx')]
    if preserve_build_outputs:
        preserved.extend([Path('build'), Path('app/build')])
    for rel in preserved:
        source = prev / rel
        destination = android / rel
        if source.exists():
            if destination.exists():
                shutil.rmtree(destination)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(destination))
    new_files = set()
    for root, dirnames, filenames in os.walk(android):
        rel_dir = Path(root).relative_to(android)
        if _is_preserved_cache_rel(rel_dir.parts):
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if not _is_preserved_cache_rel((*rel_dir.parts, d))]
        for filename in filenames:
            rel = rel_dir / filename
            new_files.add(rel)
            new_path = android / rel
            old_path = prev / rel
            if old_path.is_file() and not old_path.is_symlink() and not new_path.is_symlink() and filecmp.cmp(new_path, old_path, shallow=False):
                shutil.move(str(old_path), str(new_path))
            else:
                status['changed'].append(str(rel))
    for root, dirnames, filenames in os.walk(prev):
        rel_dir = Path(root).relative_to(prev)
        if _is_preserved_cache_rel(rel_dir.parts):
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if not _is_preserved_cache_rel((*rel_dir.parts, d))]
        for filename in filenames:
            rel = rel_dir / filename
            if rel not in new_files:
                status['changed'].append(str(rel))
    shutil.rmtree(prev)


def validate_config(config):
    extra = config.get('extra', {})
    require(extra.get('appVariant') == 'preview', 'Embedded config is not preview')
    require(config.get('name') == 'T3 Code Preview', 'Unexpected preview branding')
    require(config.get('android', {}).get('package') == PACKAGE, 'Wrong Android package')
    require('nightly' in config.get('icon', '').lower(), 'Nightly icon is missing')
    clerk = extra.get('clerk', {})
    relay = extra.get('relay', {}).get('url')
    require((clerk.get('publishableKey') or '').startswith('pk_') and clerk.get('jwtTemplate') and relay,
            'T3 Connect sign-in is disabled; check existing .env overrides')
    return {'enabled': True, 'relay': relay, 'publishableKey': clerk['publishableKey'],
            'jwtTemplate': clerk['jwtTemplate']}


def signing_identity(state, env):
    signing = state / 'signing'
    signing.mkdir(mode=0o700, exist_ok=True)
    os.chmod(signing, 0o700)
    password = signing / 'password'
    key = signing / 'nightly.p12'
    require(not key.exists() or password.exists(), 'Existing signing key is missing its password file')
    if not password.exists():
        with open(password, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as stream:
            stream.write(secrets.token_urlsafe(36))
    os.chmod(password, 0o600)
    env['T3_APK_SIGNING_PASSWORD'] = password.read_text().strip()
    if not key.exists():
        run(['keytool', '-genkeypair', '-keystore', key, '-storetype', 'PKCS12',
             '-alias', 'nightly', '-storepass:env', 'T3_APK_SIGNING_PASSWORD',
             '-keypass:env', 'T3_APK_SIGNING_PASSWORD', '-keyalg', 'RSA', '-keysize', '3072',
             '-validity', '10000', '-dname', 'CN=T3 Code Personal Nightly'], env=env)
    os.chmod(key, 0o600)
    cert = subprocess.run(['keytool', '-exportcert', '-keystore', str(key), '-alias', 'nightly',
                           '-storepass:env', 'T3_APK_SIGNING_PASSWORD'], env=env, capture_output=True, check=True).stdout
    fingerprint = hashlib.sha256(cert).hexdigest()
    pin = signing / 'certificate.sha256'
    if pin.exists():
        require(pin.read_text().strip() == fingerprint, 'Persistent signing certificate changed')
    else:
        pin.write_text(fingerprint + '\n')
    return key, fingerprint


def prepare_gradle_distribution(android, gradle_home):
    properties = dict(line.split('=', 1) for line in
                      (android / 'gradle/wrapper/gradle-wrapper.properties').read_text().splitlines()
                      if '=' in line and not line.startswith('#'))
    url = properties['distributionUrl'].replace('\\:', ':')
    require(url.startswith('https://services.gradle.org/distributions/'),
            'Unexpected Gradle distribution origin; review it before building')
    filename = url.rsplit('/', 1)[1]
    value = int(hashlib.md5(url.encode()).hexdigest(), 16)
    key = ''
    while value:
        value, remainder = divmod(value, 36)
        key = '0123456789abcdefghijklmnopqrstuvwxyz'[remainder] + key
    directory = gradle_home / 'wrapper/dists' / filename.removesuffix('.zip') / key
    if (directory / (filename + '.ok')).exists():
        return
    directory.mkdir(parents=True, exist_ok=True)
    expected = properties.get('distributionSha256Sum') or urllib.request.urlopen(
        url + '.sha256', timeout=120).read().decode().strip().split()[0]
    archive = directory / filename
    if not archive.exists() or file_sha(archive) != expected:
        print('Downloading and verifying the pinned Gradle wrapper distribution', flush=True)
        temporary = archive.with_suffix('.download')
        with urllib.request.urlopen(url, timeout=120) as response, open(temporary, 'wb') as target:
            shutil.copyfileobj(response, target)
        require(file_sha(temporary) == expected, 'Gradle distribution checksum mismatch')
        temporary.replace(archive)


def build_parallelism():
    return os.cpu_count() or 10


def _groovy_string(value):
    return "'" + str(value).replace('\\', '\\\\').replace("'", "\\'") + "'"


def prepare_gradle_init_script(state, full_r8=False, ccache_bin=None):
    lines = [
        'gradle.projectsLoaded {',
        "    def appProject = rootProject.findProject(':app')",
        '    if (appProject != null) {',
        '        appProject.afterEvaluate {',
        "            def reactExt = appProject.extensions.findByName('react')",
        '            if (reactExt != null) {',
        "                reactExt.hermesFlags.set(['-O', '-g0'])",
        '            }',
    ]
    if not full_r8:
        proguard = state / 'r8-dontoptimize.pro'
        write_if_changed(proguard, '-dontoptimize\n')
        lines.extend([
            "            def androidExt = appProject.extensions.findByName('android')",
            '            if (androidExt != null) {',
            f'                androidExt.buildTypes.release.proguardFile(new File({_groovy_string(proguard)}))',
            '            }',
        ])
    lines.extend([
        '        }',
        '    }',
    ])
    if ccache_bin:
        ccache_arg = _groovy_string(ccache_bin)
        lines.extend([
            '    rootProject.allprojects { proj ->',
            '        proj.afterEvaluate {',
            "            def androidExt = proj.extensions.findByName('android')",
            '            if (androidExt != null) {',
            '                androidExt.defaultConfig.externalNativeBuild.cmake.arguments(',
            f'                    "-DCMAKE_C_COMPILER_LAUNCHER=" + {ccache_arg},',
            f'                    "-DCMAKE_CXX_COMPILER_LAUNCHER=" + {ccache_arg}',
            '                )',
            '            }',
            '        }',
            '    }',
        ])
    lines.append('}')
    init_script = state / 'gradle-build-speed.init.gradle'
    write_if_changed(init_script, '\n'.join(lines) + '\n')
    return init_script


def gradle_arguments(abi, properties, workers, init_script=None, configuration_cache=True):
    args = ['./gradlew', ':app:assembleRelease', '-x', ':app:lintVitalRelease',
            f'-PreactNativeArchitectures={abi}',
            '--build-cache', '--parallel', f'--max-workers={workers}', '--daemon']
    if configuration_cache:
        args.extend(['--configuration-cache', '--configuration-cache-problems=warn'])
    else:
        args.append('--no-configuration-cache')
    args.extend([
        '-Dorg.gradle.daemon.idletimeout=300000',
        '-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=1536m',
        '-Pkotlin.compiler.execution.strategy=in-process',
        *[f'-P{k}={v}' for k, v in properties.items()],
        '--console=plain',
    ])
    if init_script is not None:
        args.extend(['--init-script', str(init_script)])
    return args


def configure_native_build(env, state, checkout, workers):
    env['CMAKE_BUILD_PARALLEL_LEVEL'] = str(workers)
    ccache_bin = shutil.which('ccache')
    if ccache_bin:
        ccache_dir = state / 'ccache'
        ccache_dir.mkdir(parents=True, exist_ok=True)
        env['CCACHE_DIR'] = str(ccache_dir)
        env['CCACHE_BASEDIR'] = str(checkout)
        env['CCACHE_NOHASHDIR'] = 'true'
        env['CCACHE_SLOPPINESS'] = 'pch_defines,time_macros,include_file_mtime,include_file_ctime'
    return ccache_bin


def prepare_nitro_gradle_init_script(state, full_r8=False, ccache_bin=None):
    # Local builds never upload native symbols: compile without DWARF and skip the symbols zip.
    no_debug_info = '-O2 -g0 -DNDEBUG'
    cmake_arguments = [f'-DCMAKE_{lang}_FLAGS_RELWITHDEBINFO={no_debug_info}' for lang in ('C', 'CXX')]
    if ccache_bin:
        cmake_arguments += [f'-DCMAKE_{lang}_COMPILER_LAUNCHER={ccache_bin}' for lang in ('C', 'CXX')]
    lines = [
        'gradle.projectsLoaded {',
        '    rootProject.allprojects { proj ->',
        '        proj.afterEvaluate {',
        "            def androidExt = proj.extensions.findByName('android')",
        '            if (androidExt == null) return',
        '            androidExt.defaultConfig.externalNativeBuild.cmake.arguments(',
        *[f'                {_groovy_string(argument)},' for argument in cmake_arguments],
        '            )',
        "            if (proj.path == ':app') {",
        "                androidExt.buildTypes.release.ndk.debugSymbolLevel = 'NONE'",
    ]
    if not full_r8:
        proguard = state / 'r8-dontoptimize.pro'
        write_if_changed(proguard, '-dontoptimize\n')
        lines.append(f'                androidExt.buildTypes.release.proguardFile(new File({_groovy_string(proguard)}))')
    lines.extend(['            }', '        }', '    }', '}'])
    init_script = state / 'gradle-nitro-build-speed.init.gradle'
    write_if_changed(init_script, '\n'.join(lines) + '\n')
    return init_script


def nitro_gradle_arguments(abi, version_code, version_name, workers, init_script):
    return ['./gradlew', ':app:assembleRelease', '-x', ':app:lintVitalRelease',
            '-x', ':app:lintVitalAnalyzeRelease', f'-PnitroUIAbis={abi}',
            f'-PnitroVersionCode={version_code}', f'-PnitroVersionName={version_name}',
            '-PnitroUISkipSourceMap=true',
            '--build-cache', '--parallel', f'--max-workers={workers}', '--daemon',
            '--configuration-cache', '--configuration-cache-problems=warn',
            '-Dorg.gradle.daemon.idletimeout=300000',
            '-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=1536m',
            '-Pkotlin.compiler.execution.strategy=in-process', '--console=plain',
            '--init-script', str(init_script)]


def preview_stream_key(checkout):
    # preview-stream.ts bundles these viewers; a clean build tree makes index blobs the content.
    listed = run(['git', 'ls-files', '-s', '--', 'apps/mobile/src/features/browser',
                  'apps/mobile/src/features/devices', 'packages/client-runtime/src/preview',
                  'packages/client-runtime/src/device', 'apps/mobile-nitro/scripts/preview-stream.ts'],
                 cwd=checkout, capture=True)
    return digest(listed)


def nitro_prepare_key(checkout, nitro, env, install_key):
    native = run(['node', 'scripts/native-fingerprint.ts', 'android'], cwd=nitro, env=env, capture=True)
    return digest({'native': native, 'install': install_key, 'checkout': str(checkout)})


def invalidate_configuration_cache(android):
    cc_dir = android / '.gradle/configuration-cache'
    if cc_dir.exists():
        shutil.rmtree(cc_dir)


def nitro_install_fingerprint(checkout, versions):
    nitro = checkout / 'apps/mobile-nitro'
    candidates = [
        checkout / 'pnpm-lock.yaml',
        checkout / 'pnpm-workspace.yaml',
        checkout / 'package.json',
        nitro / 'package.json',
        *sorted((checkout / 'packages').glob('*/package.json')),
        *sorted((nitro / 'Modules').glob('*/package.json')),
    ]
    files = {str(p.relative_to(checkout)): file_sha(p) for p in candidates if p.is_file()}
    return digest({'files': files, 'node': versions['node'], 'pnpm': versions['pnpm']})


def gradle_kts_value(text, name):
    match = re.search(rf'^\s*{name}\s*=\s*"?([\w.]+)"?\s*$', text, re.MULTILINE)
    require(match, f'{name} is missing from the Nitro app build')
    return match[1]


def latest_build_tools(sdk):
    candidates = [p for p in (sdk / 'build-tools').iterdir() if (p / 'apksigner').exists()]
    require(candidates, 'No Android build-tools with apksigner installed')
    return max(candidates, key=lambda p: tuple(int(x) for x in re.findall(r'\d+', p.name)))


def build_nitro(args, checkout, state, env, pnpm, versions, sdk, sdkmanager, source, started, builder_sha):
    abis = args.abi.split(',')
    nitro = checkout / 'apps/mobile-nitro'
    android = nitro / 'android'
    stamp = state / 'installed-revision-nitro.json'
    installed = json.loads(stamp.read_text()) if stamp.exists() else {}
    install_key = nitro_install_fingerprint(checkout, versions)
    installed_now = installed.get('installKey') != install_key or not (nitro / 'node_modules').exists()
    if installed_now:
        run([pnpm, 'install', '--filter=@t3tools/mobile-nitro...', '--frozen-lockfile'], cwd=checkout, env=env)
        write_json(stamp, {'sha': source['sha'], 'installKey': install_key, **versions})
    app_gradle = (android / 'app/build.gradle.kts').read_text()
    sdk_packages = ['platforms;android-' + gradle_kts_value(app_gradle, 'compileSdk'),
                    'ndk;' + gradle_kts_value(app_gradle, 'ndkVersion')]
    if any(not (sdk.joinpath(*package.split(';')) / 'source.properties').exists() for package in sdk_packages):
        run([sdkmanager, *sdk_packages], env=env)
    tools = latest_build_tools(sdk)
    print('Preparing the Nitro native project', flush=True)
    run(['bash', 'Modules/T3Markdown/scripts/vendor.sh'], cwd=nitro, env=env)
    preview_stamp = state / 'nitro-preview-stream.json'
    preview_key = preview_stream_key(checkout)
    preview_outputs = [nitro / 'src/features/browser/previewStream.generated.ts',
                       nitro / 'src/features/devices/deviceStream.generated.ts']
    previous_preview = json.loads(preview_stamp.read_text()) if preview_stamp.exists() else {}
    if previous_preview.get('key') != preview_key or not all(p.exists() for p in preview_outputs):
        run(['node', 'scripts/preview-stream.ts'], cwd=nitro, env=env)
        write_json(preview_stamp, {'key': preview_key})
    prepare_stamp = state / 'nitro-prepare.json'
    prepare_key = nitro_prepare_key(checkout, nitro, env, install_key)
    previous_prepare = json.loads(prepare_stamp.read_text()) if prepare_stamp.exists() else {}
    prepared = (nitro / '.nitro/android/paths.properties').exists()
    needs_prepare = previous_prepare.get('key') != prepare_key or not prepared
    prepare_env = dict(env, NITRO_UI_PREPARE_PLATFORM='android')
    signing_env = env.copy()
    print('Typechecking mobile-nitro' + ('' if needs_prepare else '; unchanged native inputs: skipping prepare'),
          flush=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        typecheck_future = pool.submit(
            run, [pnpm, 'exec', 'effect-tsgo', 'tsrs', '--noEmit', '-p', 'apps/mobile-nitro/tsconfig.json'], checkout, env)
        prepare_future = pool.submit(
            run, [pnpm, 'exec', 'nitro-ui', 'prepare'], nitro, prepare_env) if needs_prepare else None
        signing_future = pool.submit(signing_identity, state, signing_env)
        typecheck_future.result()
        if prepare_future is not None:
            prepare_future.result()
            write_json(prepare_stamp, {'key': prepare_key})
        key, certificate = signing_future.result()
    if installed_now or needs_prepare:
        invalidate_configuration_cache(android)
    prepare_gradle_distribution(android, state / 'gradle')
    # Commit time keeps versionCode rising across rebases so each APK installs over the last.
    version_code = int(run(['git', 'show', '-s', '--format=%ct', source['sha']], cwd=checkout, capture=True)) // 60
    workers = build_parallelism()
    ccache_bin = configure_native_build(env, state, checkout, workers)
    init_script = prepare_nitro_gradle_init_script(state, full_r8=args.full_r8, ccache_bin=ccache_bin)
    gradle_args = nitro_gradle_arguments(args.abi, version_code, f"p2code-{source['sha'][:12]}", workers, init_script)
    build_started = time.monotonic()
    run(gradle_args, cwd=android, env=env)
    gradle_seconds = time.monotonic() - build_started
    candidates = list((android / 'app/build/outputs/apk/release').glob('*.apk'))
    require(len(candidates) == 1, f'Expected one release APK, found {len(candidates)}')
    output = (args.output or state / 'apks').expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    name = f"t3code-nitro-{source['sha'][:12]}-{args.abi.replace(',', '_')}-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}"
    destination = output / (name + '.apk')
    with tempfile.TemporaryDirectory(prefix='apk-stage-', dir=state) as staging:
        apk = Path(staging) / 'signed.apk'
        aligned = Path(staging) / 'aligned.apk'
        run([tools / 'zipalign', '-P', '16', '-f', '4', candidates[0], aligned], env=env)
        run([tools / 'apksigner', 'sign', '--v4-signing-enabled', 'false', '--ks', key, '--ks-key-alias', 'nightly',
             '--ks-pass', 'env:T3_APK_SIGNING_PASSWORD', '--key-pass', 'env:T3_APK_SIGNING_PASSWORD',
             '--out', apk, aligned], env=signing_env)
        signature = run([tools / 'apksigner', 'verify', '--verbose', '--print-certs', apk], env=env, capture=True)
        fingerprints = re.findall(r'certificate SHA-256 digest: ([a-fA-F0-9]+)', signature)
        require(fingerprints == [certificate], 'APK signer differs from persistent certificate')
        run([tools / 'zipalign', '-c', '-P', '16', '4', apk], env=env)
        badging = run([tools / 'aapt', 'dump', 'badging', apk], env=env, capture=True)
        require(f"package: name='{NITRO_PACKAGE}'" in badging, 'APK package mismatch')
        activity = re.search(r"launchable-activity: name='([^']+)'", badging)
        require(activity, 'No launchable activity')
        with zipfile.ZipFile(apk) as bundle:
            require(bundle.getinfo('assets/main.js').file_size > 0, 'JavaScript bundle is empty')
            libraries = [entry for entry in bundle.infolist() if entry.filename.startswith('lib/') and entry.filename.endswith('.so')]
            require({entry.filename.split('/')[1] for entry in libraries} == set(abis), 'APK contains unexpected ABIs')
        receipt = {'app': 'nitro', 'source': source, 'builderSha256': builder_sha, 'tools': versions,
                   'package': NITRO_PACKAGE, 'version': re.search(r"versionName='([^']+)'", badging)[1],
                   'versionCode': re.search(r"versionCode='([^']+)'", badging)[1],
                   'launchableActivity': activity[1], 'abis': abis, 'abiEvidence': args.confirm_arm64,
                   'certificateSha256': certificate, 'bytes': apk.stat().st_size, 'sha256': file_sha(apk),
                   'nativeLibraries': len(libraries), 'gradleSeconds': round(gradle_seconds, 2),
                   'totalSeconds': round(time.monotonic() - started, 2), 'phoneInstallation': 'unverified'}
        receipts = state / 'receipts'
        receipts.mkdir(exist_ok=True)
        receipt_path = receipts / (name + '.receipt.json')
        write_json(receipt_path, receipt)
        send_apk(apk, candidates[0], destination, state / 'apks', args.taildrop_target)
        print(f"Taildrop: {args.taildrop_target or 'skipped'}\nReceipt: {receipt_path}\n"
              f"Bytes: {receipt['bytes']}\nDuration: {receipt['totalSeconds']}s total; "
              f"{receipt['gradleSeconds']}s Gradle", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--app', choices=['nitro', 'mobile'], default='nitro',
                        help='nitro: apps/mobile-nitro (default); mobile: the React Native apps/mobile')
    parser.add_argument('--source', default=UPSTREAM, help='Git URL or local repository')
    revision = parser.add_mutually_exclusive_group()
    revision.add_argument('--tag', help='Explicit upstream versioned nightly tag')
    revision.add_argument('--ref', help='Branch/ref from --source (builds its committed HEAD)')
    parser.add_argument('--checkout', type=Path,
                        help='Default: the local --source when --ref is given (build in place), else <state-dir>/checkout')
    parser.add_argument('--state-dir', type=Path, default=Path.home() / '.cache/t3-android')
    parser.add_argument('--output', type=Path, help='Default: <state-dir>/apks')
    parser.add_argument('--taildrop-target', default='prathmesh-android:', help='Taildrop destination')
    parser.add_argument('--no-send', dest='taildrop_target', action='store_const', const=None,
                        help='Keep the APK in the output directory instead of sending it')
    parser.add_argument('--abi', default='arm64-v8a', help='Comma-separated RN Android ABIs')
    parser.add_argument('--confirm-arm64', help='Phone model / evidence of ARM64 support (required for ARM64-only)')
    parser.add_argument('--sdk', type=Path, help='Android SDK; otherwise ANDROID_HOME/ANDROID_SDK_ROOT')
    parser.add_argument('--java-home', type=Path, help='JDK 17+ location')
    parser.add_argument('--full-r8', action='store_true',
                        help='Run full R8 bytecode optimization passes (slower; default keeps shrinking/obfuscation with -dontoptimize)')
    args = parser.parse_args()
    require(platform.system() in ('Darwin', 'Linux'), 'Use native macOS/Linux. WSL requires separate approval.')
    if platform.system() == 'Linux':
        require('microsoft' not in platform.release().lower(), 'WSL is not enabled by this script')
    abis = args.abi.split(',')
    require(len(set(abis)) == len(abis) and set(abis) <= {'arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'}, 'Invalid ABI list')
    require(args.abi != 'arm64-v8a' or args.confirm_arm64, 'Confirm the phone supports ARM64 with --confirm-arm64')
    started = time.monotonic()
    builder_sha = file_sha(Path(__file__))
    memory_bytes = os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE')
    print(f'Host RAM: {memory_bytes / 2**30:.1f} GiB; Gradle: {build_parallelism()} workers, 6 GiB heap', flush=True)
    if memory_bytes < 16 * 2**30:
        print('Warning: builds can approach 12–14 GiB total memory; avoid competing workloads', flush=True)
    state = args.state_dir.expanduser().resolve()
    state.mkdir(parents=True, exist_ok=True)
    local = Path(args.source).exists()
    if local:
        args.source = str(Path(args.source).resolve())
    checkout = (args.checkout or (Path(args.source) if local and args.ref else state / 'checkout')).expanduser().resolve()
    lock = open(state / 'build.lock', 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError('Another APK build is running in this state directory')
    env = dict(os.environ, APP_VARIANT='preview', NODE_ENV='production', CI='1',
               EXPO_NO_GIT_STATUS='1', T3CODE_MOBILE_UPDATES_ENABLED='0')
    if args.java_home:
        env['JAVA_HOME'] = str(args.java_home.resolve())
    if env.get('JAVA_HOME'):
        env['PATH'] = str(Path(env['JAVA_HOME']) / 'bin') + os.pathsep + env['PATH']
    java = subprocess.run(
        ['java', '-version'], env=env, capture_output=True, text=True, check=True).stderr.strip()
    java_major = re.search(r'version "(\d+)', java)
    require(java_major and int(java_major[1]) >= 17, 'JDK 17 or later is required')
    sdk_value = args.sdk or env.get('ANDROID_HOME') or env.get('ANDROID_SDK_ROOT')
    require(sdk_value, 'Set --sdk or ANDROID_HOME to an installed Android SDK')
    sdk = Path(sdk_value).expanduser().resolve()
    env['ANDROID_HOME'] = env['ANDROID_SDK_ROOT'] = str(sdk)
    env['GRADLE_USER_HOME'] = str(state / 'gradle')
    sdkmanager = sdk / 'cmdline-tools/latest/bin/sdkmanager'
    require(sdkmanager.exists(), f'Missing {sdkmanager}; install Android command-line tools')
    source = checkout_source(args, checkout)
    print(f"Source: {source['revision']} @ {source['sha']}", flush=True)
    pnpm, versions = pinned_tools(checkout, state, env)
    versions['java'] = java
    if args.app == 'nitro':
        build_nitro(args, checkout, state, env, pnpm, versions, sdk, sdkmanager, source, started, builder_sha)
        return
    fill_public_env(checkout)
    mobile = checkout / 'apps/mobile'
    android = mobile / 'android'
    stamp = state / 'installed-revision.json'
    installed = json.loads(stamp.read_text()) if stamp.exists() else {}
    install_key = install_fingerprint(checkout, versions)
    deps_installed = False
    if installed.get('installKey') != install_key or not (mobile / 'node_modules').exists():
        run([pnpm, 'install', '--filter=@t3tools/mobile...', '--frozen-lockfile'], cwd=checkout, env=env)
        write_json(stamp, {'sha': source['sha'], 'installKey': install_key, **versions})
        deps_installed = True
    requirements = tomllib.loads((mobile / 'node_modules/react-native/gradle/libs.versions.toml').read_text())['versions']
    requirements = {k: requirements[k] for k in ['compileSdk', 'buildTools', 'ndkVersion', 'agp']}
    requirements['cmake'] = env.get('CMAKE_VERSION', '3.22.1')
    platform_package = 'android-' + requirements['compileSdk']
    if requirements['compileSdk'] == '37':
        platform_package += '.0'
    sdk_packages = ['platforms;' + platform_package, 'build-tools;' + requirements['buildTools'],
                    'ndk;' + requirements['ndkVersion'], 'cmake;' + requirements['cmake']]
    if any(not (sdk.joinpath(*package.split(';')) / 'source.properties').exists() for package in sdk_packages):
        run([sdkmanager, *sdk_packages], env=env)
    sdk_identity = {package: file_sha(sdk.joinpath(*package.split(';')) / 'source.properties')
                    for package in sdk_packages}
    tools = sdk / 'build-tools' / requirements['buildTools']
    instructions = {str(p.relative_to(checkout)): file_sha(p) for p in
                    [mobile / 'README.md', checkout / 'docs/operations/development.md'] if p.exists()}
    metro_cache = state / 'metro-tmp'
    metro_cache.mkdir(parents=True, exist_ok=True)
    env['TMPDIR'] = env['TMP'] = env['TEMP'] = str(metro_cache)
    signing_env = env.copy()
    print('Typechecking mobile', flush=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        typecheck_future = pool.submit(
            run, [pnpm, 'exec', 'effect-tsgo', 'tsrs', '--noEmit', '-p', 'apps/mobile/tsconfig.json'], checkout, env)
        fingerprint_future = pool.submit(native_fingerprint, mobile, env)
        config_future = pool.submit(
            run, [pnpm, 'exec', 'expo', 'config', '--type', 'public', '--json'], mobile, env, True)
        signing_future = pool.submit(signing_identity, state, signing_env)
        typecheck_future.result()
        native_fp = fingerprint_future.result()
        config = json.loads(config_future.result())
        key, certificate = signing_future.result()
    cloud = validate_config(config)
    require(config.get('updates', {}).get('enabled') is False, 'Over-the-air updates are still enabled')
    native_stamp = state / 'native-fingerprint.json'
    previous = json.loads(native_stamp.read_text()) if native_stamp.exists() else {}
    env_files = {str(p.relative_to(checkout)): file_sha(p) for root in [checkout, mobile]
                 for p in root.glob('.env*') if p.is_file()}
    build_outputs_key = digest({'requirements': requirements, 'sdkIdentity': sdk_identity, 'abi': args.abi})
    fingerprint = digest({'native': native_fp, 'env': native_environment(env),
                          'envFiles': env_files, 'sdk': str(sdk),
                          'sdkIdentity': sdk_identity, 'abi': args.abi})
    native_valid = (android / 'app/build.gradle').exists() and bool(re.search(
        r'applicationId\s+[\'"]' + re.escape(PACKAGE) + r'[\'"]', (android / 'app/build.gradle').read_text()))
    regenerate = previous.get('fingerprint') != fingerprint or not native_valid
    preserve_build_outputs = native_valid and previous.get('buildOutputsKey') in (None, build_outputs_key)
    cache_state = 'warm caches present' if (state / 'gradle/caches').exists() else 'cold Gradle compilation caches'
    prebuild_changed_files = []
    if regenerate:
        mode_note = 'preserving build outputs' if preserve_build_outputs else 'clearing build outputs'
        print(f'Regenerating native Android project ({mode_note})', flush=True)
        with native_cache_backup(android, state, preserve_build_outputs=preserve_build_outputs) as sync_status:
            run([pnpm, 'exec', 'expo', 'prebuild', '--clean', '--platform', 'android', '--no-install'], cwd=mobile, env=env)
        prebuild_changed_files = sync_status['changed']
        write_json(native_stamp, {'fingerprint': fingerprint, 'buildOutputsKey': build_outputs_key})
    else:
        print('Unchanged native inputs: skipping prebuild', flush=True)
    if deps_installed or prebuild_changed_files:
        invalidate_configuration_cache(android)
    gradle = (android / 'app/build.gradle').read_text()
    require(re.search(r'applicationId\s+[\'"]' + re.escape(PACKAGE) + r'[\'"]', gradle), 'Wrong generated applicationId')
    for prop in PROPERTIES:
        require(prop in gradle, f'Upstream generated app does not honor {prop}')
    require('enableMinifyInReleaseBuilds' in gradle, 'Upstream release minification wiring changed')
    require(re.search(r'enableBundleCompression\s*=.*android\.enableBundleCompression', gradle),
            'Hermes compression wiring changed')
    prepare_gradle_distribution(android, state / 'gradle')
    workers = build_parallelism()
    ccache_bin = configure_native_build(env, state, checkout, workers)
    init_script = prepare_gradle_init_script(state, full_r8=args.full_r8, ccache_bin=ccache_bin)
    gradle_args = gradle_arguments(args.abi, PROPERTIES, workers, init_script=init_script, configuration_cache=True)
    build_started = time.monotonic()
    run(gradle_args, cwd=android, env=env)
    gradle_seconds = time.monotonic() - build_started
    candidates = list((android / 'app/build/outputs/apk/release').glob('*.apk'))
    require(len(candidates) == 1, f'Expected one release APK, found {len(candidates)}')
    output = (args.output or state / 'apks').expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    name = f"t3code-nightly-{source['sha'][:12]}-{args.abi.replace(',', '_')}-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}"
    destination = output / (name + '.apk')
    with tempfile.TemporaryDirectory(prefix='apk-stage-', dir=state) as staging:
        apk = Path(staging) / 'signed.apk'
        aligned = Path(staging) / 'aligned.apk'
        run([tools / 'zipalign', '-P', '16', '-f', '4', candidates[0], aligned], env=env)
        run([tools / 'apksigner', 'sign', '--v4-signing-enabled', 'false', '--ks', key, '--ks-key-alias', 'nightly',
             '--ks-pass', 'env:T3_APK_SIGNING_PASSWORD', '--key-pass', 'env:T3_APK_SIGNING_PASSWORD',
             '--out', apk, aligned], env=signing_env)
        signature = run([tools / 'apksigner', 'verify', '--verbose', '--print-certs', apk], env=env, capture=True)
        fingerprints = re.findall(r'certificate SHA-256 digest: ([a-fA-F0-9]+)', signature)
        require(fingerprints == [certificate], 'APK signer differs from persistent certificate')
        run([tools / 'zipalign', '-c', '-P', '16', '4', apk], env=env)
        badging = run([tools / 'aapt', 'dump', 'badging', apk], env=env, capture=True)
        require(f"package: name='{PACKAGE}'" in badging, 'APK package mismatch')
        activity = re.search(r"launchable-activity: name='([^']+)'", badging)
        require(activity, 'No launchable activity')
        with zipfile.ZipFile(apk) as bundle:
            info = bundle.getinfo('assets/index.android.bundle')
            require(info.compress_type == zipfile.ZIP_STORED and info.file_size > 0, 'Hermes bundle is compressed')
            libraries = [entry for entry in bundle.infolist() if entry.filename.startswith('lib/') and entry.filename.endswith('.so')]
            require(libraries, 'APK has no native libraries')
            require(all(entry.compress_type == zipfile.ZIP_DEFLATED for entry in libraries),
                    'Some native libraries are not compressed')
            require({entry.filename.split('/')[1] for entry in libraries} == set(abis), 'APK contains unexpected ABIs')
            embedded = json.loads(bundle.read('assets/app.config'))
            require(validate_config(embedded) == cloud, 'Embedded sign-in configuration differs from Expo config')
        version = re.search(r"versionName='([^']+)'", badging)[1]
        version_code = re.search(r"versionCode='([^']+)'", badging)[1]
        probes_path = state / 'tool-probes.json'
        probes = json.loads(probes_path.read_text()) if probes_path.exists() else {}
        gradle_key = digest({'wrapper': file_sha(android / 'gradle/wrapper/gradle-wrapper.properties'),
                             'java': versions['java']})
        sdk_key = digest(sdk_identity)
        probes_dirty = False
        if probes.get('gradleKey') != gradle_key or 'gradleVersion' not in probes:
            probes['gradleKey'] = gradle_key
            probes['gradleVersion'] = run(['./gradlew', '--version', '--no-daemon'], cwd=android, env=env, capture=True)
            probes_dirty = True
        if probes.get('sdkKey') != sdk_key or 'sdkPackages' not in probes:
            probes['sdkKey'] = sdk_key
            probes['sdkPackages'] = run([sdkmanager, '--list_installed'], env=env, capture=True)
            probes_dirty = True
        if probes_dirty:
            write_json(probes_path, probes)
        versions['gradle'] = probes['gradleVersion']
        versions['sdkPackages'] = probes['sdkPackages']
        versions['jdkToolchains'] = {str(p.relative_to(state / 'gradle/jdks')): p.read_text()
                                     for p in (state / 'gradle/jdks').rglob('release')}
        receipt = {'source': source, 'builderSha256': builder_sha,
                   'tools': versions, 'instructions': instructions,
                   'nativeRequirements': requirements, 'package': PACKAGE, 'version': version,
                   'versionCode': version_code, 'launchableActivity': activity[1], 'abis': abis,
                   'abiEvidence': args.confirm_arm64, 'certificateSha256': certificate,
                   'cloud': cloud, 'bytes': apk.stat().st_size, 'sha256': file_sha(apk),
                   'sizeSettings': PROPERTIES, 'nativeLibraries': len(libraries),
                   'upstreamMinificationPreserved': True,
                   'r8Mode': 'full' if args.full_r8 else 'shrink-and-obfuscate',
                   'ccacheEnabled': bool(ccache_bin),
                   'configurationCache': True,
                   'prebuildChangedFiles': len(prebuild_changed_files),
                   'cacheState': cache_state,
                   'hostMemoryBytes': memory_bytes, 'prebuildRegenerated': bool(regenerate), 'gradleSeconds': round(gradle_seconds, 2),
                   'totalSeconds': round(time.monotonic() - started, 2),
                   'validation': {'signature': True, 'certificate': True, 'package': True,
                                  'launchableActivity': True, 'abi': True, 'embeddedPreview': True,
                                  'cloudConfig': True, 'zipalign16KiB': True,
                                  'hermesBundleStored': True, 'allNativeLibrariesDeflated': True,
                                  'otaUpdatesDisabled': True},
                   'phoneInstallation': 'unverified'}
        receipts = state / 'receipts'
        receipts.mkdir(exist_ok=True)
        receipt_path = receipts / (name + '.receipt.json')
        write_json(receipt_path, receipt)
        send_apk(apk, candidates[0], destination, state / 'apks', args.taildrop_target)
        print(f"Taildrop: {args.taildrop_target or 'skipped'}\nReceipt: {receipt_path}\n"
              f"Bytes: {receipt['bytes']}\nDuration: {receipt['totalSeconds']}s total; "
              f"{receipt['gradleSeconds']}s Gradle ({cache_state})", flush=True)


if __name__ == '__main__':
    def interrupted(signum, frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, OSError, ValueError) as error:
        print(f'ERROR: {error}', file=sys.stderr)
        sys.exit(1)
