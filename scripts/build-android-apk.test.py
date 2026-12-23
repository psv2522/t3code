"""Focused tests for cache recovery, revision selection and embedded configuration."""
import importlib.util
from pathlib import Path
import tempfile
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location('builder', Path(__file__).with_name('build-android-apk.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class BuilderTests(unittest.TestCase):
    def test_publishes_before_pruning_only_older_managed_apks_and_their_signatures(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            cache = directory / 'apks'
            cache.mkdir()
            source = directory / 'validated.apk'
            source.write_text('new artifact')
            old = cache / 't3code-nightly-old-arm64-20261101-010101.apk'
            latest = cache / 't3code-nightly-new-arm64-20261102-010101.apk'
            unrelated = cache / 'other.apk'
            for path in (old, unrelated, cache / (old.name + '.idsig')):
                path.write_text('artifact')
            with patch.object(builder.os, 'replace', side_effect=OSError('disk full')):
                with self.assertRaisesRegex(OSError, 'disk full'):
                    builder.publish_apk(source, latest, cache)
            self.assertEqual(old.read_text(), 'artifact')
            self.assertFalse(latest.exists())
            self.assertFalse(list(cache.glob('.t3code-apk-*')))
            builder.publish_apk(source, latest, cache)
            self.assertEqual(latest.read_text(), 'new artifact')
            self.assertEqual(sorted(path.name for path in cache.iterdir()),
                             sorted([latest.name, unrelated.name]))

            exported = directory / 'exports'
            exported.mkdir()
            (exported / old.name).write_text('keep')
            builder.publish_apk(source, exported / latest.name, cache)
            self.assertTrue((exported / old.name).exists())

    def test_taildrop_retains_one_apk_only_when_transfer_fails(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cache = root / 'apks'
            cache.mkdir()
            for error in (None, RuntimeError('transfer failed')):
                signed = root / 'signed.apk'
                gradle = root / 'app-release.apk'
                destination = cache / 't3code-nightly-new.apk'
                old = cache / 't3code-nightly-old.apk'
                for path in (signed, gradle, old):
                    path.write_text('artifact')
                def transfer(args, **kwargs):
                    self.assertEqual(args, ['tailscale', 'file', 'cp', destination, 'phone:'])
                    self.assertTrue(destination.exists())
                    if error:
                        raise error
                with patch.object(builder, 'run', side_effect=transfer):
                    if error:
                        with self.assertRaisesRegex(RuntimeError, 'transfer failed'):
                            builder.send_apk(signed, gradle, destination, cache, 'phone:')
                    else:
                        builder.send_apk(signed, gradle, destination, cache, 'phone:')
                self.assertEqual(destination.exists(), error is not None)
                self.assertFalse(gradle.exists())
                self.assertFalse(signed.exists())
                self.assertFalse(old.exists())

    def test_gradle_uses_every_core_warm_daemon_config_cache_and_skips_lint_vital(self):
        with tempfile.TemporaryDirectory() as temp:
            state = Path(temp)
            init_script = builder.prepare_gradle_init_script(state, full_r8=False, ccache_bin='/opt/homebrew/bin/ccache')
            init_text = init_script.read_text()
            self.assertIn("reactExt.hermesFlags.set(['-O', '-g0'])", init_text)
            self.assertIn('r8-dontoptimize.pro', init_text)
            self.assertEqual((state / 'r8-dontoptimize.pro').read_text(), '-dontoptimize\n')
            self.assertIn('CMAKE_CXX_COMPILER_LAUNCHER', init_text)
            self.assertIn('/opt/homebrew/bin/ccache', init_text)

            full_init = builder.prepare_gradle_init_script(state, full_r8=True, ccache_bin=None)
            full_text = full_init.read_text()
            self.assertNotIn('r8-dontoptimize.pro', full_text)
            self.assertNotIn('CMAKE_CXX_COMPILER_LAUNCHER', full_text)

            arguments = builder.gradle_arguments('arm64-v8a', {'expo.example': 'on'}, 10, init_script=init_script)
            self.assertIn('--parallel', arguments)
            self.assertIn('--max-workers=10', arguments)
            self.assertIn('--daemon', arguments)
            self.assertNotIn('--no-daemon', arguments)
            self.assertIn('--configuration-cache', arguments)
            self.assertIn('--configuration-cache-problems=warn', arguments)
            self.assertNotIn('--no-configuration-cache', arguments)
            self.assertEqual(arguments[arguments.index('-x') + 1], ':app:lintVitalRelease')
            self.assertEqual(arguments[arguments.index('--init-script') + 1], str(init_script))
            self.assertIn('-Dorg.gradle.daemon.idletimeout=300000', arguments)
            self.assertIn('-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=1536m', arguments)
            self.assertIn('-PreactNativeArchitectures=arm64-v8a', arguments)
            self.assertIn('-Pexpo.example=on', arguments)
        with patch.object(builder.os, 'cpu_count', return_value=None):
            self.assertEqual(builder.build_parallelism(), 10)
        with patch.object(builder.os, 'cpu_count', return_value=8):
            self.assertEqual(builder.build_parallelism(), 8)

    def test_nitro_gradle_drops_debug_info_lint_and_source_map(self):
        with tempfile.TemporaryDirectory() as temp:
            state = Path(temp)
            init_script = builder.prepare_nitro_gradle_init_script(state, full_r8=False, ccache_bin='/usr/bin/ccache')
            init_text = init_script.read_text()
            self.assertIn("'-DCMAKE_CXX_FLAGS_RELWITHDEBINFO=-O2 -g0 -DNDEBUG'", init_text)
            self.assertIn("debugSymbolLevel = 'NONE'", init_text)
            self.assertIn('r8-dontoptimize.pro', init_text)
            self.assertIn("'-DCMAKE_CXX_COMPILER_LAUNCHER=/usr/bin/ccache'", init_text)
            full_text = builder.prepare_nitro_gradle_init_script(state, full_r8=True, ccache_bin=None).read_text()
            self.assertNotIn('r8-dontoptimize.pro', full_text)
            self.assertNotIn('COMPILER_LAUNCHER', full_text)

            arguments = builder.nitro_gradle_arguments('arm64-v8a', 7, 'p2code-abc', 10, init_script)
            skipped = [arguments[i + 1] for i, value in enumerate(arguments) if value == '-x']
            self.assertEqual(skipped, [':app:lintVitalRelease', ':app:lintVitalAnalyzeRelease'])
            self.assertIn('-PnitroUISkipSourceMap=true', arguments)
            self.assertIn('-PnitroUIAbis=arm64-v8a', arguments)
            self.assertIn('--configuration-cache', arguments)
            self.assertEqual(arguments[arguments.index('--init-script') + 1], str(init_script))

    def test_no_send_keeps_apk_without_taildrop(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cache = root / 'apks'
            cache.mkdir()
            signed = root / 'signed.apk'
            gradle = root / 'app-release.apk'
            for path in (signed, gradle):
                path.write_text('artifact')
            destination = cache / 't3code-nitro-new.apk'
            with patch.object(builder, 'run', side_effect=AssertionError('no transfer')):
                builder.send_apk(signed, gradle, destination, cache, None)
            self.assertEqual(destination.read_text(), 'artifact')
            self.assertFalse(gradle.exists())

    def test_native_environment_ignores_sessions_and_keeps_build_inputs(self):
        env = {'CLAUDE_CODE_SESSION_ID': 'one', 'T3CODE_THREAD_ID': 'thread',
               'EXPO_PUBLIC_KEY': 'key', 'T3CODE_RELAY_URL': 'relay',
               'ANDROID_HOME': '/sdk', 'JAVA_HOME': '/java', 'APP_VARIANT': 'preview'}
        selected = builder.native_environment(env)
        self.assertEqual(selected, {key: env[key] for key in (
            'EXPO_PUBLIC_KEY', 'T3CODE_RELAY_URL', 'ANDROID_HOME', 'JAVA_HOME', 'APP_VARIANT')})
        self.assertEqual(selected, builder.native_environment({**env, 'CLAUDE_CODE_SESSION_ID': 'two'}))
        self.assertNotEqual(selected, builder.native_environment({**env, 'T3CODE_RELAY_URL': 'other'}))

    def test_native_fingerprint_uses_expo_android_inputs(self):
        with patch.object(builder, 'run', return_value='T3_NATIVE_FINGERPRINT=' + 'a' * 40) as run:
            self.assertEqual(builder.native_fingerprint(Path('/mobile'), {}), 'a' * 40)
            args, kwargs = run.call_args
            self.assertEqual(args[0][:2], ['node', '--eval'])
            self.assertIn("platforms: ['android']", args[0][2])
            self.assertIn("'android/**'", args[0][2])
            self.assertIn("'modules/*/android/src/**'", args[0][2])
            self.assertIn("'plugins/withIos*'", args[0][2])
            self.assertEqual(kwargs['cwd'], Path('/mobile'))
        with patch.object(builder, 'run', return_value='invalid'):
            with self.assertRaisesRegex(RuntimeError, 'native fingerprint'):
                builder.native_fingerprint(Path('/mobile'), {})

    def test_numeric_nightly_order_excludes_moving_android_tag(self):
        self.assertGreater(builder.version_key('v0.1.4-nightly.20261028.3824'),
                           builder.version_key('v0.1.4-nightly.20261027.99999'))
        with self.assertRaises(RuntimeError):
            builder.version_key('android-nightly')

    def test_explicit_tag_fetch_avoids_moving_tag_and_preserves_dirty_checkout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / 'source'
            source.mkdir()
            builder.run(['git', 'init', '-q', source])
            (source / 'package.json').write_text('{}')
            builder.run(['git', 'add', 'package.json'], cwd=source)
            builder.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                         '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], cwd=source)
            for tag in ['android-nightly', 'v0.1.4-nightly.20261028.2', 'v0.1.4-nightly.20261028.10']:
                builder.run(['git', '-c', 'tag.gpgSign=false', 'tag', tag], cwd=source)
            args = SimpleNamespace(source=str(source), ref=None, tag=None)
            checkout = root / 'checkout'
            result = builder.checkout_source(args, checkout)
            self.assertEqual(result['tag'], 'v0.1.4-nightly.20261028.10')
            self.assertEqual(builder.run(['git', 'tag'], cwd=checkout, capture=True), result['tag'])
            (checkout / 'package.json').write_text('unrelated edit')
            with self.assertRaisesRegex(RuntimeError, 'has changes'):
                builder.checkout_source(args, checkout)
            self.assertEqual((checkout / 'package.json').read_text(), 'unrelated edit')

    def test_in_place_build_needs_clean_tree_on_requested_ref(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp).resolve()
            commit = ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                      '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'fixture']
            builder.run(['git', 'init', '-q', '-b', 'main', repo])
            builder.run(commit, cwd=repo)
            builder.run(['git', 'branch', 'custom'], cwd=repo)
            builder.run(commit, cwd=repo)
            args = SimpleNamespace(source=str(repo), ref='custom', tag=None)
            with self.assertRaisesRegex(RuntimeError, 'Check out custom'):
                builder.checkout_source(args, repo)
            builder.run(['git', 'checkout', '-q', 'custom'], cwd=repo)
            result = builder.checkout_source(args, repo)
            self.assertEqual(result['sha'], builder.run(['git', 'rev-parse', 'HEAD'], cwd=repo, capture=True))
            (repo / 'edit').write_text('unrelated edit')
            with self.assertRaisesRegex(RuntimeError, 'has changes'):
                builder.checkout_source(args, repo)
            self.assertEqual((repo / 'edit').read_text(), 'unrelated edit')

    def test_native_caches_restore_after_failed_regeneration(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            android = root / 'android'
            for name in ['.gradle/history', 'app/.cxx/ninja', 'app/build/dex']:
                path = android / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('old cache')
            with self.assertRaisesRegex(RuntimeError, 'prebuild failed'):
                with builder.native_cache_backup(android, root):
                    self.assertFalse(android.exists())
                    android.mkdir()
                    (android / 'partial').write_text('half-built')
                    raise RuntimeError('prebuild failed')
            self.assertEqual((android / '.gradle/history').read_text(), 'old cache')
            self.assertEqual((android / 'app/.cxx/ninja').read_text(), 'old cache')
            self.assertEqual((android / 'app/build/dex').read_text(), 'old cache')
            self.assertFalse((android / 'partial').exists())
            self.assertFalse((root / 'android-prev').exists())

    def test_recovers_caches_from_interrupted_previous_run(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            backup = root / 'native-cache-backup/gradle'
            backup.mkdir(parents=True)
            (backup / 'history').write_text('saved')
            android = root / 'android'
            with builder.native_cache_backup(android, root):
                self.assertFalse((android / '.gradle').exists())
            self.assertEqual((android / '.gradle/history').read_text(), 'saved')

    def test_prebuild_sync_preserves_build_outputs_and_unchanged_file_mtimes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            android = root / 'android'
            for rel, body in [
                ('.gradle/history', 'gradle-cache'),
                ('app/.cxx/ninja', 'cxx-cache'),
                ('app/build/dex', 'compiled-dex'),
                ('app/build.gradle', 'same-gradle'),
                ('app/src/main/AndroidManifest.xml', 'old-manifest'),
            ]:
                p = android / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(body)
            old_mtime = 1_700_000_000
            builder.os.utime(android / 'app/build.gradle', (old_mtime, old_mtime))

            with builder.native_cache_backup(android, root, preserve_build_outputs=True) as status:
                self.assertFalse(android.exists())
                (android / 'app/src/main').mkdir(parents=True)
                (android / 'app/build.gradle').write_text('same-gradle')
                (android / 'app/src/main/AndroidManifest.xml').write_text('new-manifest')

            self.assertEqual((android / '.gradle/history').read_text(), 'gradle-cache')
            self.assertEqual((android / 'app/.cxx/ninja').read_text(), 'cxx-cache')
            self.assertEqual((android / 'app/build/dex').read_text(), 'compiled-dex')
            self.assertEqual(int((android / 'app/build.gradle').stat().st_mtime), old_mtime)
            self.assertEqual((android / 'app/src/main/AndroidManifest.xml').read_text(), 'new-manifest')
            self.assertEqual(status['changed'], ['app/src/main/AndroidManifest.xml'])
            self.assertFalse((root / 'android-prev').exists())

    def test_install_fingerprint_tracks_lockfile_and_local_module_ts_not_app_ts(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            (repo / 'pnpm-lock.yaml').write_text('lock: 1')
            (repo / 'package.json').write_text('{}')
            (repo / 'apps/mobile/src').mkdir(parents=True)
            (repo / 'apps/mobile/package.json').write_text('{}')
            (repo / 'apps/mobile/src/App.tsx').write_text('v1')
            (repo / 'apps/mobile/modules/demo/src').mkdir(parents=True)
            (repo / 'apps/mobile/modules/demo/android/src').mkdir(parents=True)
            (repo / 'apps/mobile/modules/demo/src/index.ts').write_text('mod1')
            (repo / 'apps/mobile/modules/demo/android/src/Demo.kt').write_text('kt1')
            versions = {'node': '26.15.0', 'pnpm': '12.26.0'}

            k1 = builder.install_fingerprint(repo, versions)
            (repo / 'apps/mobile/src/App.tsx').write_text('v2')
            (repo / 'apps/mobile/modules/demo/android/src/Demo.kt').write_text('kt2')
            self.assertEqual(builder.install_fingerprint(repo, versions), k1)

            (repo / 'apps/mobile/modules/demo/src/index.ts').write_text('mod2')
            self.assertNotEqual(builder.install_fingerprint(repo, versions), k1)

    def test_env_fill_preserves_existing_values(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            existing = 'T3CODE_RELAY_URL=https://my-relay.example\nEXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_custom\nUNRELATED=keep\n'
            (root / '.env').write_text(existing)
            (root / '.env.example').write_text(
                'T3CODE_RELAY_URL=https://relay.t3.codes\nT3CODE_CLERK_PUBLISHABLE_KEY=pk_default\n'
                'T3CODE_CLERK_JWT_TEMPLATE=t3-relay\nOTHER=ignored\n')
            builder.fill_public_env(root)
            self.assertEqual((root / '.env').read_text(), existing + '\nT3CODE_CLERK_JWT_TEMPLATE=t3-relay\n')
            self.assertEqual((root / '.env').stat().st_mode & 0o777, 0o600)

    def test_rejects_disabled_connect_and_wrong_variant(self):
        config = {'name': 'T3 Code Preview', 'icon': '../../nightly.png',
                  'android': {'package': builder.PACKAGE},
                  'extra': {'appVariant': 'preview', 'relay': {'url': 'https://relay.t3.codes'},
                            'clerk': {'publishableKey': 'pk_live_public', 'jwtTemplate': 't3-relay'}}}
        self.assertTrue(builder.validate_config(config)['enabled'])
        config['extra']['appVariant'] = 'production'
        with self.assertRaises(RuntimeError):
            builder.validate_config(config)
        config['extra']['appVariant'] = 'preview'
        config['extra']['clerk'] = {}
        with self.assertRaises(RuntimeError):
            builder.validate_config(config)


if __name__ == '__main__':
    unittest.main()
