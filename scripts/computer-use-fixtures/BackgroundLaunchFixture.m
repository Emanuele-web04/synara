// Owned AppKit target. Its controls report their own state independently of
// the driving agent. The setup entrypoint is scoped to the exact fixture bundle.
#import <AppKit/AppKit.h>

@interface BackgroundLaunchDelegate : NSObject <NSApplicationDelegate>
@property(strong) NSWindow *window;
@property NSInteger reopenCount;
@property(strong) NSTextField *nameField;
@property(strong) NSTextField *cityField;
@property(strong) NSScrollView *list;
@property(strong) NSTextField *receiptLabel;
@property(copy) NSArray<NSString *> *submittedValues;
@property NSUInteger menuCount;
@property NSUInteger submissionCount;
@property(copy) NSString *sampleId;
@end

@implementation BackgroundLaunchDelegate
- (void)record {
    NSString *path = [[NSBundle.mainBundle.bundlePath stringByDeletingLastPathComponent]
        stringByAppendingPathComponent:@"state.json"];
    NSMutableDictionary *state = [@{@"pid": @(getpid()), @"reopenCount": @(self.reopenCount),
        @"windows": @(NSApp.windows.count), @"hidden": @(NSApp.hidden)} mutableCopy];
    if (self.list.documentView) {
        NSTextView *rows = (NSTextView *)self.list.documentView;
        NSRect visible = NSOffsetRect(self.list.documentVisibleRect, -rows.textContainerOrigin.x,
            -rows.textContainerOrigin.y);
        NSRange glyphs = [rows.layoutManager glyphRangeForBoundingRect:visible inTextContainer:rows.textContainer];
        NSRange chars = [rows.layoutManager characterRangeForGlyphRange:glyphs actualGlyphRange:NULL];
        // Whole visible labels are enough to prove that scrolling reached a named row.
        NSArray *visibleRows = [[rows.string substringWithRange:chars] componentsSeparatedByString:@"\n"];
        [state addEntriesFromDictionary:@{
            @"windowId": @(self.window.windowNumber), @"name": self.nameField.stringValue,
            @"city": self.cityField.stringValue, @"menuCount": @(self.menuCount),
            @"scrollY": @(NSMinY(self.list.documentVisibleRect)),
            @"visibleRows": visibleRows, @"windowVisible": @(self.window.visible),
            @"submissionCount": @(self.submissionCount), @"submission": self.submittedValues ?: @[],
            @"sampleId": self.sampleId ?: @""
        }];
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
    [data writeToFile:path atomically:YES];
}
- (NSTextField *)field:(NSString *)name atY:(CGFloat)y {
    NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(20, y, 260, 26)];
    field.placeholderString = name;
    [field setAccessibilityLabel:name];
    [self.window.contentView addSubview:field];
    return field;
}
- (void)changed:(NSNotification *)note { [self record]; }
- (void)sample:(NSNotification *)note {
    self.sampleId = note.userInfo[@"sampleId"];
    [self record];
}
- (void)markVisit:(id)sender {
    self.menuCount++;
    self.receiptLabel.stringValue = @"Visit marked";
    [self record];
}
- (void)submit:(id)sender {
    self.submissionCount++;
    self.submittedValues = @[self.nameField.stringValue, self.cityField.stringValue];
    self.receiptLabel.stringValue = [@"Submitted: " stringByAppendingString:
        [self.submittedValues componentsJoinedByString:@", "]];
    [self record];
}
- (void)installBenchControls {
    [self.window setContentSize:NSMakeSize(440, 450)];
    self.window.title = @"Interaction Bench";
    NSMenu *bar = [NSMenu new];
    NSMenuItem *appMenu = [bar addItemWithTitle:@"Interaction Bench" action:nil keyEquivalent:@""];
    appMenu.submenu = [[NSMenu alloc] initWithTitle:@"Interaction Bench"];
    NSMenu *actions = [[NSMenu alloc] initWithTitle:@"Actions"];
    [bar addItemWithTitle:@"Actions" action:nil keyEquivalent:@""].submenu = actions;
    [actions addItemWithTitle:@"Mark Visit" action:@selector(markVisit:) keyEquivalent:@""].target = self;
    NSApp.mainMenu = bar;
    self.nameField = [self field:@"Name" atY:397];
    self.cityField = [self field:@"City" atY:359];
    self.receiptLabel = [NSTextField labelWithString:@"Ready"];
    self.receiptLabel.frame = NSMakeRect(20, 288, 396, 24);
    [self.window.contentView addSubview:self.receiptLabel];
    NSButton *submit = [NSButton buttonWithTitle:@"Submit" target:self action:@selector(submit:)];
    submit.frame = NSMakeRect(16, 319, 80, 30);
    [self.window.contentView addSubview:submit];
    self.list = [[NSScrollView alloc] initWithFrame:NSMakeRect(20, 20, 395, 255)];
    self.list.hasVerticalScroller = YES;
    NSTextView *rows = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 370, 2400)];
    rows.editable = NO;
    rows.selectable = NO;
    NSMutableArray *labels = [NSMutableArray new];
    for (NSUInteger i = 1; i <= 120; i++) [labels addObject:[NSString stringWithFormat:@"Row %lu", (unsigned long)i]];
    rows.string = [labels componentsJoinedByString:@"\n"];
    self.list.documentView = rows;
    [self.list.contentView scrollToPoint:NSZeroPoint];
    [self.list reflectScrolledClipView:self.list.contentView];
    [self.list setAccessibilityLabel:@"Rows"];
    [self.window.contentView addSubview:self.list];
    NSNotificationCenter *events = NSNotificationCenter.defaultCenter;
    for (NSTextField *field in @[self.nameField, self.cityField]) {
        [events addObserver:self selector:@selector(changed:) name:NSControlTextDidChangeNotification object:field];
    }
    self.list.contentView.postsBoundsChangedNotifications = YES;
    [events addObserver:self selector:@selector(changed:) name:NSViewBoundsDidChangeNotification object:self.list.contentView];
    [NSDistributedNotificationCenter.defaultCenter addObserver:self selector:@selector(sample:)
        name:@"SynaraFixtureSample" object:NSBundle.mainBundle.bundleIdentifier
        suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
    [self.window makeFirstResponder:self.nameField];
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(20, 20, 280, 140)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.title = NSBundle.mainBundle.bundleIdentifier;
    self.window.releasedWhenClosed = NO;
    if ([[NSBundle.mainBundle objectForInfoDictionaryKey:@"InteractionBenchmark"] boolValue]) {
        [self installBenchControls];
    } else {
        NSTextField *label = [NSTextField labelWithString:@"Owned background-launch verification"];
        label.frame = NSMakeRect(15, 50, 250, 40);
        [self.window.contentView addSubview:label];
    }
    [self.window orderBack:nil];
    [self record];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)flag {
    self.reopenCount += 1;
    [self record];
    return YES;
}
- (void)application:(NSApplication *)app openFiles:(NSArray<NSString *> *)files {
    [app replyToOpenOrPrint:NSApplicationDelegateReplySuccess];
    [self record];
}
- (void)applicationDidHide:(NSNotification *)note { [self record]; }
- (void)applicationDidUnhide:(NSNotification *)note { [self record]; }
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--session") == 0) {
            NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
            if (!session || ![session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue]) return 2;
            puts([session[@"CGSSessionScreenIsLocked"] boolValue] ? "locked" : "unlocked");
            return 0;
        }
        if (argc == 4) {
            if (strcmp(argv[1], "--registered") == 0) {
                NSURL *url = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@(argv[2])];
                return [url.path.stringByResolvingSymlinksInPath isEqualToString:@(argv[3])] ? 0 : 2;
            }
            if (strcmp(argv[1], "--terminate-bundle") == 0 || strcmp(argv[1], "--lookup-bundle") == 0) {
                NSString *identifier = @(argv[2]);
                if (![identifier hasPrefix:@"app.synara.fixture.background-launch."]) return 2;
                for (NSRunningApplication *owned in
                    [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier]) {
                    if ([owned.bundleURL.path isEqualToString:@(argv[3])]) {
                        if (strcmp(argv[1], "--lookup-bundle") == 0) printf("%d\n", owned.processIdentifier);
                        else [owned terminate];
                    }
                }
                return 0;
            }
            NSRunningApplication *app = [NSRunningApplication
                runningApplicationWithProcessIdentifier:atoi(argv[2])];
            if (!app || ![app.bundleIdentifier hasPrefix:@"app.synara.fixture.background-launch."]
                || ![app.bundleURL.path isEqualToString:@(argv[3])]) return 2;
            NSString *command = @(argv[1]);
            if ([command isEqualToString:@"--hide"]) return [app hide] ? 0 : 3;
            if ([command isEqualToString:@"--terminate"]) return [app terminate] ? 0 : 3;
            if ([command isEqualToString:@"--state"]) {
                printf("{\"hidden\":%s}\n", app.hidden ? "true" : "false");
                return 0;
            }
            if ([command isEqualToString:@"--sample"]) {
                NSString *sampleId = NSUUID.UUID.UUIDString;
                [NSDistributedNotificationCenter.defaultCenter postNotificationName:@"SynaraFixtureSample"
                    object:app.bundleIdentifier userInfo:@{@"sampleId": sampleId} deliverImmediately:YES];
                puts(sampleId.UTF8String);
                return 0;
            }
            return 4;
        }
        if (argc != 1) return 4;
        NSApplication *app = NSApplication.sharedApplication;
        BackgroundLaunchDelegate *delegate = [BackgroundLaunchDelegate new];
        app.delegate = delegate;
        [app run];
    }
}
