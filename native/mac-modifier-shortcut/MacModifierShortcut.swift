import CoreGraphics
import Darwin
import Foundation

let arguments = CommandLine.arguments
guard arguments.count == 3, let left = UInt64(arguments[1]), let right = UInt64(arguments[2]) else {
  FileHandle.standardError.write(Data("usage: t3-mac-modifier-shortcut <left-mask> <right-mask>\n".utf8))
  exit(2)
}

let both = left | right
let state = CGEventSourceStateID.combinedSessionState

func announce(_ message: String) {
  FileHandle.standardError.write(Data((message + "\n").utf8))
}

func keyDowns() -> UInt32 {
  CGEventSource.counterForEventType(state, eventType: .keyDown)
}

var active = false
var idleKeyDowns = keyDowns()
announce("ready")
while getppid() != 1 {
  let flags = CGEventSource.flagsState(state).rawValue
  let pressed = flags & both == both
  if pressed && !active && keyDowns() == idleKeyDowns { announce("trigger") }
  active = pressed
  if flags & both == 0 { idleKeyDowns = keyDowns() }
  usleep(120_000)
}
