// Что видно на экране сверху вниз: владелец, слой, размер. osascript -l JavaScript test/mac-top.js
ObjC.import("CoreGraphics"); ObjC.import("AppKit");
const l = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)));
const f = $.NSScreen.mainScreen.frame.size;
JSON.stringify({ front: ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.localizedName), screen: [f.width, f.height], windows: l.map(w => ({ o: w.kCGWindowOwnerName, p: w.kCGWindowOwnerPID, l: w.kCGWindowLayer, b: [w.kCGWindowBounds.X, w.kCGWindowBounds.Y, w.kCGWindowBounds.Width, w.kCGWindowBounds.Height], a: w.kCGWindowAlpha })).filter(w => w.o !== "Control Center" && w.o !== "Window Server" && w.o !== "Пункт управления") });
