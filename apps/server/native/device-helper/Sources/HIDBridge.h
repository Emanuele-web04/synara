// HID event injection into a booted simulator.
//
// Two transports behind one interface, chosen by CoreSimulator version:
//
// - Xcode 27 (CoreSimulator 1155.4) and later: XPC dictionaries to the guest's
//   `dtuhidd` daemon (DTUHIDTransport). The guest drops legacy Indigo input
//   there while the host-side send still succeeds, so there is no fallback.
// - Earlier toolchains: Indigo messages built by SimulatorKit's
//   `IndigoHIDMessageFor*` C functions and delivered through
//   `SimDeviceLegacyHIDClient`. The struct layout and the two-payload touch
//   message are ported from facebook/idb's FBSimulatorIndigoHID.
//
// Objective-C because it does raw struct surgery on private message buffers.

#import <Foundation/Foundation.h>

#import "DTUHIDTransport.h"

NS_ASSUME_NONNULL_BEGIN

/// Rotation is absent: the simulator exposes no rotation button, so orientation changes go through simctl (see HEADER.md).
typedef NS_ENUM(NSInteger, SynaraHardwareButton) {
  SynaraHardwareButtonHome,
  SynaraHardwareButtonLock,
  SynaraHardwareButtonSide,
  SynaraHardwareButtonSiri,
  SynaraHardwareButtonVolumeUp,
  SynaraHardwareButtonVolumeDown,
};

BOOL SynaraHardwareButtonFromName(NSString *name, SynaraHardwareButton *outButton);

@interface SynaraHIDBridge : NSObject

- (BOOL)attachToDevice:(id)device
                 error:(NSError **)error NS_SWIFT_NAME(attach(toDevice:));

/// Injection paths used to fail silently while RPC acked ok; comparing this counter around an injection turns any increase into an error.
@property(nonatomic, readonly) NSInteger undeliveredEventCount;

@property(nonatomic, readonly, copy, nullable) NSString *undeliveredReason;

@property(nonatomic, readonly, copy) NSString *transportName;

- (void)beginInput NS_SWIFT_NAME(beginInput());

- (void)sendTouchAtX:(double)x y:(double)y down:(BOOL)down
    NS_SWIFT_NAME(sendTouch(x:y:down:));

- (void)tapAtX:(double)x y:(double)y holdMs:(NSInteger)holdMs
    NS_SWIFT_NAME(tap(x:y:holdMs:));

- (void)dragFromX:(double)startX
                y:(double)startY
              toX:(double)endX
             endY:(double)endY
       durationMs:(NSInteger)durationMs
             edge:(SynaraTouchEdge)edge
    NS_SWIFT_NAME(drag(startX:startY:endX:endY:durationMs:edge:));

- (void)sendKeyUsage:(uint32_t)usage down:(BOOL)down
    NS_SWIFT_NAME(sendKey(usage:down:));

- (void)tapKeyUsage:(uint32_t)usage NS_SWIFT_NAME(tapKey(usage:));

- (NSInteger)typeText:(NSString *)text NS_SWIFT_NAME(type(text:));

- (void)sendButton:(SynaraHardwareButton)button down:(BOOL)down
    NS_SWIFT_NAME(sendButton(_:down:));
- (void)tapButton:(SynaraHardwareButton)button NS_SWIFT_NAME(tapButton(_:));

- (void)invalidate;

@end

NS_ASSUME_NONNULL_END
