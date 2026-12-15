#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface SynaraAXBridge : NSObject

@property (nonatomic, strong, nullable) id device;

@property (nonatomic, assign) NSTimeInterval requestTimeout;

- (BOOL)prepare;

/// Serializes the frontmost application's accessibility tree.
///
/// Must NOT be called on the main queue: the delegate performs blocking waits.
/// Returns nil and fills `error` when no translation object is produced (the
/// usual cause is a simulator that has not finished booting SpringBoard).
- (nullable NSDictionary *)frontmostTreeWithMaxDepth:(NSInteger)maxDepth
                                               error:(NSError **)error
    NS_SWIFT_NAME(frontmostTree(maxDepth:));

- (nullable NSDictionary *)setFocusedValue:(NSString *)value
                                     error:(NSError **)error
    NS_SWIFT_NAME(setFocusedValue(_:));

@end

NS_ASSUME_NONNULL_END
