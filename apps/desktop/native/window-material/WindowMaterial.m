// FILE: WindowMaterial.m
// Purpose: Node-API addon that sets the macOS window-server background blur radius for a
//          BrowserWindow, so the translucent shell can show the desktop at any blur amount.
// Layer: Desktop native (macOS only, loaded in the Electron main process)
// Exports: setBackgroundBlurRadius(nativeWindowHandle: Buffer, radius: number) => boolean,
//          readScreenLocked() => boolean | null, beginDictation(), endDictation(text?)
//
// Electron only exposes vibrancy on/off. The adjustable blur behind a window comes from
// the private CGSSetWindowBackgroundBlurRadius call (the one iTerm2 and Ghostty use).
// WindowServer only accepts it from the connection that owns the window, so it has to
// run in-process rather than in the AppSnap helper. Both symbols are resolved with dlsym:
// if a future macOS drops them the addon still loads and reports failure, and the caller
// falls back to plain vibrancy.

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CGSession.h>
#include <dlfcn.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// ─── Node-API (ABI-stable C surface, declared here to avoid a headers dependency) ───

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_callback_info__* napi_callback_info;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

extern napi_status napi_get_cb_info(napi_env env, napi_callback_info info, size_t* argc,
                                    napi_value* argv, napi_value* this_arg, void** data);
extern napi_status napi_get_buffer_info(napi_env env, napi_value value, void** data,
                                        size_t* length);
extern napi_status napi_get_value_int32(napi_env env, napi_value value, int32_t* result);
extern napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char* buf,
                                               size_t bufsize, size_t* result);
extern napi_status napi_get_boolean(napi_env env, bool value, napi_value* result);
extern napi_status napi_get_null(napi_env env, napi_value* result);
extern napi_status napi_create_function(napi_env env, const char* utf8name, size_t length,
                                        napi_callback cb, void* data, napi_value* result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char* utf8name,
                                           napi_value value);

// ─── Private window-server calls ───

typedef int32_t CGSConnectionID;
typedef int32_t (*CGSMainConnectionIDFn)(void);
typedef int32_t (*CGSSetWindowBackgroundBlurRadiusFn)(CGSConnectionID connection,
                                                       int32_t windowNumber, int32_t radius);

static const int32_t kMaxBlurRadius = 100;

static bool setBlurRadius(NSWindow* window, int32_t radius) {
  static CGSMainConnectionIDFn mainConnectionID = NULL;
  static CGSSetWindowBackgroundBlurRadiusFn setWindowBlurRadius = NULL;
  static bool resolved = false;
  if (!resolved) {
    resolved = true;
    mainConnectionID = (CGSMainConnectionIDFn)dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
    setWindowBlurRadius = (CGSSetWindowBackgroundBlurRadiusFn)dlsym(
        RTLD_DEFAULT, "CGSSetWindowBackgroundBlurRadius");
  }
  if (mainConnectionID == NULL || setWindowBlurRadius == NULL) return false;

  // The blur only shows through a non-opaque window with a clear background. A fully clear
  // background (alpha 0) with a native shadow makes macOS draw a gap between the window
  // border and its contents, so keep a sliver of alpha and have the shadow recomputed.
  [window setOpaque:NO];
  [window setBackgroundColor:[[NSColor clearColor] colorWithAlphaComponent:0.01]];
  bool ok = setWindowBlurRadius(mainConnectionID(), (int32_t)[window windowNumber], radius) == 0;
  [window setHasShadow:YES];
  [window invalidateShadow];
  return ok;
}

static napi_value SetBackgroundBlurRadius(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {NULL, NULL};
  bool ok = false;

  void* handleData = NULL;
  size_t handleLength = 0;
  int32_t radius = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == 0 && argc == 2 &&
      napi_get_buffer_info(env, argv[0], &handleData, &handleLength) == 0 &&
      handleLength == sizeof(void*) && napi_get_value_int32(env, argv[1], &radius) == 0) {
    // BrowserWindow.getNativeWindowHandle() on macOS is a buffer holding an NSView*.
    NSView* view = (__bridge NSView*)(*(void**)handleData);
    NSWindow* window = [view window];
    if (window != nil) {
      if (radius < 0) radius = 0;
      if (radius > kMaxBlurRadius) radius = kMaxBlurRadius;
      ok = setBlurRadius(window, radius);
    }
  }

  napi_value result = NULL;
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value ReadScreenLocked(napi_env env, __unused napi_callback_info info) {
  NSDictionary* session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  NSNumber* locked = session[@"CGSSessionScreenIsLocked"];
  napi_value result = NULL;
  // An unlocked session can omit the flag. A missing session is a different
  // result: there is no WindowServer session whose lock state we can report.
  if (session == nil || (locked != nil && ![locked isKindOfClass:[NSNumber class]])) {
    napi_get_null(env, &result);
  } else {
    napi_get_boolean(env, [locked boolValue], &result);
  }
  return result;
}

// Keep a reference to the original field, never its contents. Only a direct
// write to that same field is safe. A keystroke could land in another app.
static id dictationField;
static CFRange dictationRange;

static id focusedTextField(CFRange* range) {
  pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  if (pid <= 0 || pid == NSRunningApplication.currentApplication.processIdentifier ||
      !AXIsProcessTrusted()) return nil;

  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, 0.2f);
  CFTypeRef value = NULL;
  AXError status = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute, &value);
  CFRelease(app);
  id field = CFBridgingRelease(value);
  if (status != kAXErrorSuccess || !field ||
      CFGetTypeID((__bridge CFTypeRef)field) != AXUIElementGetTypeID()) return nil;

  AXUIElementRef element = (__bridge AXUIElementRef)field;
  AXUIElementSetMessagingTimeout(element, 0.2f);
  NSArray* keys = @[(__bridge NSString*)kAXRoleAttribute, (__bridge NSString*)kAXSubroleAttribute,
                    (__bridge NSString*)kAXSelectedTextRangeAttribute];
  CFArrayRef attributes = NULL;
  status = AXUIElementCopyMultipleAttributeValues(element, (__bridge CFArrayRef)keys, 0, &attributes);
  NSArray* values = CFBridgingRelease(attributes);
  if (status != kAXErrorSuccess || values.count != keys.count ||
      (![values[0] isEqual:(__bridge NSString*)kAXTextFieldRole] &&
       ![values[0] isEqual:(__bridge NSString*)kAXTextAreaRole]) ||
      [values[1] isEqual:(__bridge NSString*)kAXSecureTextFieldSubrole]) return nil;
  AXValueRef selection = (__bridge AXValueRef)values[2];
  if (CFGetTypeID(selection) != AXValueGetTypeID() ||
      !AXValueGetValue(selection, kAXValueCFRangeType, range) ||
      range->location < 0 || range->length < 0) return nil;
  if (pid != NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) return nil;
  return field;
}

static napi_value BeginDictation(napi_env env, __unused napi_callback_info info) {
  // Only a known, non-secure text field can start a recording.
  dictationField = focusedTextField(&dictationRange);
  napi_value result = NULL;
  napi_get_boolean(env, dictationField != nil, &result);
  return result;
}

static napi_value EndDictation(napi_env env, napi_callback_info info) {
  id original = dictationField;
  dictationField = nil;
  size_t argc = 1;
  napi_value arg = NULL;
  size_t length = 0;
  bool inserted = false;
  if (original && napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) == 0 && argc == 1 &&
      napi_get_value_string_utf8(env, arg, NULL, 0, &length) == 0 && length > 0 && length <= 65536) {
    NSMutableData* bytes = [NSMutableData dataWithLength:length + 1];
    if (napi_get_value_string_utf8(env, arg, bytes.mutableBytes, bytes.length, &length) == 0) {
      NSString* text = [[NSString alloc] initWithBytes:bytes.bytes length:length
                                              encoding:NSUTF8StringEncoding];
      CFRange range;
      id current = focusedTextField(&range);
      if (text && current && CFEqual((__bridge CFTypeRef)original, (__bridge CFTypeRef)current) &&
          range.location == dictationRange.location && range.length == dictationRange.length) {
        inserted = AXUIElementSetAttributeValue((__bridge AXUIElementRef)original,
                                                kAXSelectedTextAttribute,
                                                (__bridge CFStringRef)text) == kAXErrorSuccess;
      }
    }
  }
  napi_value result = NULL;
  napi_get_boolean(env, inserted, &result);
  return result;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env,
                                                                         napi_value exports) {
  napi_value fn = NULL;
  if (napi_create_function(env, "setBackgroundBlurRadius", (size_t)-1, SetBackgroundBlurRadius,
                           NULL, &fn) == 0) {
    napi_set_named_property(env, exports, "setBackgroundBlurRadius", fn);
  }
  if (napi_create_function(env, "readScreenLocked", (size_t)-1, ReadScreenLocked, NULL, &fn) == 0) {
    napi_set_named_property(env, exports, "readScreenLocked", fn);
  }
  if (napi_create_function(env, "beginDictation", (size_t)-1, BeginDictation, NULL, &fn) == 0) {
    napi_set_named_property(env, exports, "beginDictation", fn);
  }
  if (napi_create_function(env, "endDictation", (size_t)-1, EndDictation, NULL, &fn) == 0) {
    napi_set_named_property(env, exports, "endDictation", fn);
  }
  return exports;
}
