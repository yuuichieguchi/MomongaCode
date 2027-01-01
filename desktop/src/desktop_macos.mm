#import <Cocoa/Cocoa.h>
#import <UserNotifications/UserNotifications.h>
#import <WebKit/WebKit.h>

#include "server_launcher.hpp"

#include <csignal>
#include <cstring>
#include <filesystem>
#include <string>

static NSString* const kBridgeName = @"momongaBridge";
static NSString* const kLaunchAgentLabel = @"com.momongacode.desktop";

static NSString* launch_agent_path() {
    return [NSHomeDirectory() stringByAppendingPathComponent:@"Library/LaunchAgents/com.momongacode.desktop.plist"];
}

static BOOL is_launch_at_login_enabled() {
    return [[NSFileManager defaultManager] fileExistsAtPath:launch_agent_path()];
}

static BOOL set_launch_at_login_enabled(BOOL enabled) {
    NSString* plistPath = launch_agent_path();
    NSFileManager* fm = [NSFileManager defaultManager];
    if (!enabled) {
        if ([fm fileExistsAtPath:plistPath]) {
            [fm removeItemAtPath:plistPath error:nil];
        }
        return NO;
    }
    NSString* dir = [plistPath stringByDeletingLastPathComponent];
    [fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    NSString* exe = NSBundle.mainBundle.executablePath;
    if (!exe || exe.length == 0) return NO;
    NSDictionary* plist = @{
        @"Label": kLaunchAgentLabel,
        @"ProgramArguments": @[exe, @"--minimized"],
        @"RunAtLoad": @YES,
        @"KeepAlive": @NO,
    };
    BOOL ok = [plist writeToFile:plistPath atomically:YES];
    return ok && is_launch_at_login_enabled();
}

static BOOL is_allowed_origin(NSURL* url, uint16_t port) {
    if (!url || port == 0) return NO;
    NSString* scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"about"] || [scheme isEqualToString:@"data"]) return YES;
    return [scheme isEqualToString:@"http"] &&
           [url.host isEqualToString:@"127.0.0.1"] &&
           [url.port unsignedShortValue] == port;
}

static BOOL is_allowed_security_origin(WKSecurityOrigin* origin, uint16_t port) {
    if (!origin || port == 0) return NO;
    return [origin.protocol.lowercaseString isEqualToString:@"http"] &&
           [origin.host isEqualToString:@"127.0.0.1"] &&
           origin.port == static_cast<NSInteger>(port);
}

static NSString* bridge_js_source() {
    return @"(function(){"
            "if(window.momongaDesktop)return;"
            "if(window.location.protocol!=='http:'||window.location.hostname!=='127.0.0.1')return;"
            "var pending={};var seq=1;"
            "window.__momongaBridgeReply=function(id,val){"
            "  var fn=pending[id];if(fn){delete pending[id];fn(val);}"
            "};"
            "window.momongaDesktop={"
            "  isDesktop:true,"
            "  platform:'darwin',"
            "  pickFolder:function(initialPath){"
            "    return new Promise(function(resolve){"
            "      var id=String(seq++);"
            "      pending[id]=resolve;"
            "      window.webkit.messageHandlers.momongaBridge.postMessage({action:'pickFolder',id:id,initialPath:initialPath||''});"
            "    });"
            "  },"
            "  openExternal:function(url){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'openExternal',url:String(url||'')});"
            "  },"
            "  revealPath:function(path){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'revealPath',path:String(path||'')});"
            "  },"
            "  copyText:function(text){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'copyText',text:String(text||'')});"
            "    return true;"
            "  },"
            "  notify:function(title,body){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'notify',title:String(title||''),body:String(body||'')});"
            "  },"
            "  setBotBadge:function(activeBots,pendingApprovals){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'setBotBadge',activeBots:Number(activeBots||0),pendingApprovals:Number(pendingApprovals||0)});"
            "  },"
            "  setLaunchAtLogin:function(enabled){"
            "    return new Promise(function(resolve){"
            "      var id=String(seq++);"
            "      pending[id]=resolve;"
            "      window.webkit.messageHandlers.momongaBridge.postMessage({action:'setLaunchAtLogin',id:id,enabled:Boolean(enabled)});"
            "    });"
            "  },"
            "  getLaunchAtLogin:function(){"
            "    return new Promise(function(resolve){"
            "      var id=String(seq++);"
            "      pending[id]=resolve;"
            "      window.webkit.messageHandlers.momongaBridge.postMessage({action:'getLaunchAtLogin',id:id});"
            "    });"
            "  },"
            "  restartServer:function(){"
            "    window.webkit.messageHandlers.momongaBridge.postMessage({action:'restartServer'});"
            "  }"
            "};"
            "})();";
}

@interface MomongaAppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate>
@property (strong) NSWindow* window;
@property (strong) WKWebView* webView;
@property (strong) NSStatusItem* statusItem;
@property (assign) momonga_desktop::ServerLauncher* launcher;
@property (assign) int activeBots;
@property (assign) int pendingApprovals;
@property (assign) BOOL forceQuit;
@property (assign) BOOL launchedMinimized;
@property (assign) BOOL initialStatusChecked;
@property (strong) NSTimer* statusTimer;
@property (strong) dispatch_source_t sigtermSource;
@property (strong) dispatch_source_t sigintSource;
@end

@implementation MomongaAppDelegate

- (void)updateTrayIcon {
    if (self.activeBots > 0 || self.pendingApprovals > 0) {
        if (!self.statusItem) {
            self.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
        }
        NSString* title = self.pendingApprovals > 0
            ? [NSString stringWithFormat:@"M•%d!", self.pendingApprovals]
            : [NSString stringWithFormat:@"M•%d", self.activeBots];
        self.statusItem.button.title = title;

        NSMenu* menu = [[NSMenu alloc] initWithTitle:@"MomongaCode"];
        NSMenuItem* openItem = [menu addItemWithTitle:@"Open MomongaCode" action:@selector(handleOpenMainWindow:) keyEquivalent:@""];
        openItem.target = self;
        NSMenuItem* approvalsItem = [menu addItemWithTitle:[NSString stringWithFormat:@"Pending Approvals (%d)", self.pendingApprovals]
                                                    action:@selector(handleOpenBots:)
                                             keyEquivalent:@""];
        approvalsItem.target = self;
        [menu addItem:[NSMenuItem separatorItem]];
        NSMenuItem* pauseItem = [menu addItemWithTitle:@"Pause All Bots" action:@selector(handlePauseAllBots:) keyEquivalent:@""];
        pauseItem.target = self;
        [menu addItem:[NSMenuItem separatorItem]];
        NSMenuItem* quitItem = [menu addItemWithTitle:@"Quit MomongaCode" action:@selector(handleQuitRequested:) keyEquivalent:@"q"];
        quitItem.target = self;
        self.statusItem.menu = menu;
    } else if (self.statusItem) {
        [[NSStatusBar systemStatusBar] removeStatusItem:self.statusItem];
        self.statusItem = nil;
    }
}

- (void)handleOpenMainWindow:(id)sender {
    (void)sender;
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (void)handleOpenBots:(id)sender {
    (void)sender;
    [self handleOpenMainWindow:nil];
    [self.webView evaluateJavaScript:@"document.querySelector('#mode-bot-btn')?.click();" completionHandler:nil];
}

- (void)handlePauseAllBots:(id)sender {
    (void)sender;
    if (self.launcher) {
        dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
            self.launcher->post_pause_all();
            dispatch_async(dispatch_get_main_queue(), ^{
                self.activeBots = 0;
                [self updateTrayIcon];
            });
        });
    }
}

- (void)handleRestartServer:(id)sender {
    (void)sender;
    [self startBackendAndLoad];
}

- (void)handleQuitRequested:(id)sender {
    (void)sender;
    self.forceQuit = YES;
    [NSApp terminate:nil];
}

- (void)replyBridge:(NSString*)callId rawJson:(NSString*)rawJson {
    NSData* idData = [NSJSONSerialization dataWithJSONObject:@[callId ?: @"0"] options:0 error:nil];
    NSString* idArr = [[NSString alloc] initWithData:idData encoding:NSUTF8StringEncoding];
    NSString* js = [NSString stringWithFormat:@"window.__momongaBridgeReply((%@)[0], %@);", idArr ?: @"[\"0\"]", rawJson ?: @"null"];
    [self.webView evaluateJavaScript:js completionHandler:nil];
}

- (void)replyBridgeString:(NSString*)callId value:(NSString*)value {
    if (!value) {
        [self replyBridge:callId rawJson:@"null"];
        return;
    }
    NSData* data = [NSJSONSerialization dataWithJSONObject:@[value] options:0 error:nil];
    NSString* arr = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSString* raw = arr ? [NSString stringWithFormat:@"(%@)[0]", arr] : @"null";
    [self replyBridge:callId rawJson:raw];
}

- (void)webView:(WKWebView*)webView
    decidePolicyForNavigationAction:(WKNavigationAction*)navigationAction
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    (void)webView;
    NSURL* url = navigationAction.request.URL;
    uint16_t port = self.launcher ? self.launcher->port() : 0;
    if (is_allowed_origin(url, port)) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    NSString* scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    decisionHandler(WKNavigationActionPolicyCancel);
}

- (WKWebView*)webView:(WKWebView*)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration*)configuration
               forNavigationAction:(WKNavigationAction*)navigationAction
                    windowFeatures:(WKWindowFeatures*)windowFeatures {
    (void)webView;
    (void)configuration;
    (void)windowFeatures;
    NSURL* url = navigationAction.request.URL;
    NSString* scheme = url.scheme.lowercaseString;
    if (url && ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"])) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    return nil;
}

- (void)webView:(WKWebView*)webView runJavaScriptAlertPanelWithMessage:(NSString*)message initiatedByFrame:(WKFrameInfo*)frame completionHandler:(void (^)(void))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert* alert = [[NSAlert alloc] init];
    alert.messageText = @"MomongaCode";
    alert.informativeText = message ?: @"";
    [alert addButtonWithTitle:@"OK"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse) {
        completionHandler();
    }];
}

- (void)webView:(WKWebView*)webView runJavaScriptConfirmPanelWithMessage:(NSString*)message initiatedByFrame:(WKFrameInfo*)frame completionHandler:(void (^)(BOOL))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert* alert = [[NSAlert alloc] init];
    alert.messageText = @"MomongaCode";
    alert.informativeText = message ?: @"";
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response) {
        completionHandler(response == NSAlertFirstButtonReturn);
    }];
}

- (void)webView:(WKWebView*)webView runJavaScriptTextInputPanelWithPrompt:(NSString*)prompt defaultText:(NSString*)defaultText initiatedByFrame:(WKFrameInfo*)frame completionHandler:(void (^)(NSString*))completionHandler {
    (void)webView;
    (void)frame;
    NSAlert* alert = [[NSAlert alloc] init];
    alert.messageText = prompt ?: @"MomongaCode";
    NSTextField* input = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 320, 24)];
    input.stringValue = defaultText ?: @"";
    alert.accessoryView = input;
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response) {
        completionHandler(response == NSAlertFirstButtonReturn ? input.stringValue : nil);
    }];
}

- (void)userContentController:(WKUserContentController*)userContentController didReceiveScriptMessage:(WKScriptMessage*)message {
    (void)userContentController;
    uint16_t port = self.launcher ? self.launcher->port() : 0;
    if (!is_allowed_security_origin(message.frameInfo.securityOrigin, port)) return;
    if (![message.body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary* dict = (NSDictionary*)message.body;
    NSString* action = [dict[@"action"] isKindOfClass:[NSString class]] ? dict[@"action"] : @"";

    if ([action isEqualToString:@"pickFolder"]) {
        NSString* callId = [dict[@"id"] isKindOfClass:[NSString class]] ? dict[@"id"] : @"0";
        NSString* initialPath = [dict[@"initialPath"] isKindOfClass:[NSString class]] ? dict[@"initialPath"] : @"";
        NSOpenPanel* panel = [NSOpenPanel openPanel];
        panel.canChooseDirectories = YES;
        panel.canChooseFiles = NO;
        panel.allowsMultipleSelection = NO;
        if (initialPath.length > 0) {
            panel.directoryURL = [NSURL fileURLWithPath:initialPath isDirectory:YES];
        }
        [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
            if (result == NSModalResponseOK && panel.URL.path.length > 0) {
                [self replyBridgeString:callId value:panel.URL.path];
            } else {
                [self replyBridgeString:callId value:nil];
            }
        }];
    } else if ([action isEqualToString:@"openExternal"]) {
        NSString* urlStr = [dict[@"url"] isKindOfClass:[NSString class]] ? dict[@"url"] : @"";
        NSURL* u = [NSURL URLWithString:urlStr];
        if (u && ([u.scheme.lowercaseString isEqualToString:@"https"] || [u.scheme.lowercaseString isEqualToString:@"http"])) {
            [[NSWorkspace sharedWorkspace] openURL:u];
        }
    } else if ([action isEqualToString:@"revealPath"]) {
        NSString* path = [dict[@"path"] isKindOfClass:[NSString class]] ? dict[@"path"] : @"";
        if (path.length > 0 && [[NSFileManager defaultManager] fileExistsAtPath:path]) {
            [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[[NSURL fileURLWithPath:path]]];
        }
    } else if ([action isEqualToString:@"copyText"]) {
        NSString* text = [dict[@"text"] isKindOfClass:[NSString class]] ? dict[@"text"] : @"";
        NSPasteboard* pb = [NSPasteboard generalPasteboard];
        [pb clearContents];
        [pb setString:text forType:NSPasteboardTypeString];
    } else if ([action isEqualToString:@"notify"]) {
        NSString* title = [dict[@"title"] isKindOfClass:[NSString class]] ? dict[@"title"] : @"MomongaCode";
        NSString* body = [dict[@"body"] isKindOfClass:[NSString class]] ? dict[@"body"] : @"";
        UNMutableNotificationContent* content = [[UNMutableNotificationContent alloc] init];
        content.title = title;
        content.body = body;
        UNNotificationRequest* req = [UNNotificationRequest requestWithIdentifier:[NSUUID UUID].UUIDString content:content trigger:nil];
        [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:req withCompletionHandler:nil];
    } else if ([action isEqualToString:@"setBotBadge"]) {
        self.activeBots = [dict[@"activeBots"] intValue];
        self.pendingApprovals = [dict[@"pendingApprovals"] intValue];
        [self updateTrayIcon];
    } else if ([action isEqualToString:@"getLaunchAtLogin"]) {
        NSString* callId = [dict[@"id"] isKindOfClass:[NSString class]] ? dict[@"id"] : @"0";
        [self replyBridge:callId rawJson:(is_launch_at_login_enabled() ? @"true" : @"false")];
    } else if ([action isEqualToString:@"setLaunchAtLogin"]) {
        NSString* callId = [dict[@"id"] isKindOfClass:[NSString class]] ? dict[@"id"] : @"0";
        BOOL enabled = [dict[@"enabled"] boolValue];
        BOOL saved = set_launch_at_login_enabled(enabled);
        [self replyBridge:callId rawJson:(saved ? @"true" : @"false")];
    } else if ([action isEqualToString:@"restartServer"]) {
        [self startBackendAndLoad];
    }
}

- (void)showErrorPage:(const std::string&)errMsg {
    NSString* raw = [NSString stringWithUTF8String:errMsg.c_str()] ?: @"Failed to start local MomongaCode server.";
    NSString* escaped = [[[[raw stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"]
                                stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"]
                               stringByReplacingOccurrencesOfString:@">" withString:@"&gt;"]
                              stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"];
    NSString* html = [NSString stringWithFormat:
        @"<!doctype html><html><body style='margin:0;height:100vh;display:flex;align-items:center;"
         "justify-content:center;background:#0d1117;color:#f0f6fc;font-family:-apple-system,system-ui,sans-serif'>"
         "<div style='max-width:480px;padding:28px;border-radius:14px;background:#161b22;border:1px solid #30363d'>"
         "<h2 style='margin:0 0 10px;font-size:18px'>MomongaCode failed to start</h2>"
         "<p style='margin:0 0 16px;color:#8b949e;font-size:13px;line-height:1.5'>%@</p>"
         "<button onclick='location.reload()' "
         "style='padding:8px 14px;border-radius:8px;border:1px solid #30363d;background:#238636;color:#fff;cursor:pointer'>Retry</button>"
         "</div></body></html>", escaped];
    [self.webView loadHTMLString:html baseURL:nil];
}

- (void)startBackendAndLoad {
    NSString* loadingHtml =
        @"<!doctype html><html><body style='margin:0;height:100vh;display:flex;align-items:center;"
         "justify-content:center;background:#0d1117;color:#f0f6fc;font-family:-apple-system,system-ui,sans-serif'>"
         "<div style='text-align:center'>"
         "<div style='font-size:20px;font-weight:600;margin-bottom:8px'>MomongaCode</div>"
         "<div style='font-size:13px;color:#8b949e'>Starting local agent backend...</div>"
         "</div></body></html>";
    [self.webView loadHTMLString:loadingHtml baseURL:nil];

    __weak MomongaAppDelegate* weakSelf = self;
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        std::string err;
        bool ok = weakSelf.launcher && weakSelf.launcher->start(err, 25000);
        dispatch_async(dispatch_get_main_queue(), ^{
            MomongaAppDelegate* strongSelf = weakSelf;
            if (!strongSelf) return;
            if (ok) {
                NSString* urlStr = [NSString stringWithUTF8String:strongSelf.launcher->tokenized_url().c_str()];
                [strongSelf.webView loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:urlStr]]];
                [strongSelf pollBotStatus];
            } else {
                [strongSelf handleOpenMainWindow:nil];
                [strongSelf showErrorPage:err];
            }
        });
    });
}

- (void)buildMenuBar {
    NSMenu* mainMenu = [[NSMenu alloc] initWithTitle:@""];
    NSMenuItem* appItem = [[NSMenuItem alloc] init];
    NSMenu* appMenu = [[NSMenu alloc] initWithTitle:@"MomongaCode"];
    [appMenu addItemWithTitle:@"Hide MomongaCode" action:@selector(hide:) keyEquivalent:@"h"];
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* restartItem = [appMenu addItemWithTitle:@"Restart Backend" action:@selector(handleRestartServer:) keyEquivalent:@""];
    restartItem.target = self;
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem* quitItem = [appMenu addItemWithTitle:@"Quit MomongaCode" action:@selector(handleQuitRequested:) keyEquivalent:@"q"];
    quitItem.target = self;
    appItem.submenu = appMenu;
    [mainMenu addItem:appItem];

    NSMenuItem* editItem = [[NSMenuItem alloc] init];
    NSMenu* editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [mainMenu addItem:editItem];

    NSMenuItem* botsItem = [[NSMenuItem alloc] init];
    NSMenu* botsMenu = [[NSMenu alloc] initWithTitle:@"MomongaBot"];
    NSMenuItem* openBots = [botsMenu addItemWithTitle:@"Open MomongaBot" action:@selector(handleOpenBots:) keyEquivalent:@"b"];
    openBots.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    openBots.target = self;
    NSMenuItem* pauseAll = [botsMenu addItemWithTitle:@"Pause All Bots" action:@selector(handlePauseAllBots:) keyEquivalent:@""];
    pauseAll.target = self;
    botsItem.submenu = botsMenu;
    [mainMenu addItem:botsItem];

    [NSApp setMainMenu:mainMenu];
}

- (void)pollBotStatus {
    if (!self.launcher || !self.launcher->is_running()) return;
    __weak MomongaAppDelegate* weakSelf = self;
    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_BACKGROUND, 0), ^{
        auto st = weakSelf.launcher ? weakSelf.launcher->query_desktop_status(1500) : momonga_desktop::DesktopStatus{};
        if (!st.ok) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            MomongaAppDelegate* strongSelf = weakSelf;
            if (!strongSelf) return;
            strongSelf.activeBots = st.active_bots;
            strongSelf.pendingApprovals = st.pending_approvals;
            [strongSelf updateTrayIcon];
            if (!strongSelf.initialStatusChecked) {
                strongSelf.initialStatusChecked = YES;
                if (strongSelf.launchedMinimized && st.active_bots == 0 && st.pending_approvals == 0) {
                    [strongSelf handleOpenMainWindow:nil];
                }
            }
        });
    });
}

- (void)installSignalHandlers {
    std::signal(SIGTERM, SIG_IGN);
    std::signal(SIGINT, SIG_IGN);
    __weak MomongaAppDelegate* weakSelf = self;
    self.sigtermSource = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.sigtermSource, ^{
        MomongaAppDelegate* s = weakSelf;
        if (!s) return;
        s.forceQuit = YES;
        if (s.launcher) s.launcher->stop();
        [NSApp terminate:nil];
    });
    dispatch_resume(self.sigtermSource);

    self.sigintSource = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGINT, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.sigintSource, ^{
        MomongaAppDelegate* s = weakSelf;
        if (!s) return;
        s.forceQuit = YES;
        if (s.launcher) s.launcher->stop();
        [NSApp terminate:nil];
    });
    dispatch_resume(self.sigintSource);
}

- (BOOL)applicationShouldHandleReopen:(NSApplication*)sender hasVisibleWindows:(BOOL)flag {
    (void)sender;
    if (!flag) {
        [self handleOpenMainWindow:nil];
    }
    return YES;
}

- (BOOL)windowShouldClose:(NSWindow*)sender {
    (void)sender;
    if (self.activeBots > 0 || self.pendingApprovals > 0) {
        [self.window orderOut:nil];
        return NO;
    }
    return YES;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)sender {
    (void)sender;
    if (self.forceQuit) return NSTerminateNow;
    if (self.activeBots > 0 || self.pendingApprovals > 0) {
        NSAlert* alert = [[NSAlert alloc] init];
        alert.messageText = @"Bots are still active";
        alert.informativeText = @"Hide MomongaCode to the menu bar to keep bots running, or pause all bots and quit.";
        [alert addButtonWithTitle:@"Hide to Menu Bar"];
        [alert addButtonWithTitle:@"Stop Bots & Quit"];
        [alert addButtonWithTitle:@"Cancel"];
        NSModalResponse resp = [alert runModal];
        if (resp == NSAlertFirstButtonReturn) {
            [self.window orderOut:nil];
            return NSTerminateCancel;
        }
        if (resp == NSAlertSecondButtonReturn) {
            if (self.launcher) self.launcher->post_pause_all();
            self.activeBots = 0;
            return NSTerminateNow;
        }
        return NSTerminateCancel;
    }
    return NSTerminateNow;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)sender {
    (void)sender;
    return self.activeBots == 0 && self.pendingApprovals == 0;
}

- (void)applicationDidFinishLaunching:(NSNotification*)notification {
    (void)notification;
    [self buildMenuBar];
    [self installSignalHandlers];
    [[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionBadge) completionHandler:^(BOOL, NSError*) {}];

    NSRect frame = NSMakeRect(0, 0, 1280, 820);
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    self.window = [[NSWindow alloc] initWithContentRect:frame styleMask:style backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"MomongaCode";
    self.window.minSize = NSMakeSize(900, 620);
    self.window.backgroundColor = [NSColor colorWithCalibratedRed:0.05 green:0.07 blue:0.09 alpha:1.0];
    self.window.delegate = self;
    [self.window center];

    WKWebViewConfiguration* cfg = [[WKWebViewConfiguration alloc] init];
    WKUserContentController* ucc = [[WKUserContentController alloc] init];
    [ucc addScriptMessageHandler:self name:kBridgeName];
    WKUserScript* bridgeScript = [[WKUserScript alloc] initWithSource:bridge_js_source()
                                                        injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                     forMainFrameOnly:YES];
    [ucc addUserScript:bridgeScript];
    cfg.userContentController = ucc;

    self.webView = [[WKWebView alloc] initWithFrame:frame configuration:cfg];
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.webView.navigationDelegate = self;
    self.webView.UIDelegate = self;
    [self.window.contentView addSubview:self.webView];

    BOOL minimized = NO;
    for (NSString* arg in NSProcessInfo.processInfo.arguments) {
        if ([arg isEqualToString:@"--minimized"]) minimized = YES;
    }
    self.launchedMinimized = minimized;
    if (!minimized) {
        [self.window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
    }

    [self startBackendAndLoad];
    self.statusTimer = [NSTimer scheduledTimerWithTimeInterval:5.0 target:self selector:@selector(pollBotStatus) userInfo:nil repeats:YES];
}

- (void)applicationWillTerminate:(NSNotification*)notification {
    (void)notification;
    [self.statusTimer invalidate];
    self.statusTimer = nil;
    if (self.sigtermSource) {
        dispatch_source_cancel(self.sigtermSource);
        self.sigtermSource = nil;
    }
    if (self.sigintSource) {
        dispatch_source_cancel(self.sigintSource);
        self.sigintSource = nil;
    }
    if (self.launcher) self.launcher->stop();
}

@end

int main(int argc, char** argv) {
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--smoke-test") == 0) {
            return momonga_desktop::ServerLauncher::run_smoke_test();
        }
    }
    @autoreleasepool {
        NSApplication* app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        momonga_desktop::ServerLauncher launcher;
        MomongaAppDelegate* del = [[MomongaAppDelegate alloc] init];
        del.launcher = &launcher;
        app.delegate = del;
        [app run];
        launcher.stop();
    }
    return 0;
}
