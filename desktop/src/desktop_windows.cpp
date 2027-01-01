#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#include "server_launcher.hpp"

#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <unknwn.h>

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>

namespace {

momonga_desktop::ServerLauncher g_launcher;
HWND g_hwnd = nullptr;
int g_active_bots = 0;
int g_pending_approvals = 0;
bool g_launched_minimized = false;
bool g_initial_status_checked = false;
bool g_tray_added = false;
bool g_using_webview2 = false;
std::atomic<bool> g_poll_in_flight{false};

constexpr UINT WM_MOMONGA_TRAY = WM_APP + 10;
constexpr UINT WM_MOMONGA_STATUS = WM_APP + 11;
constexpr UINT_PTR TIMER_BOT_POLL = 1;
constexpr UINT IDM_OPEN = 1001;
constexpr UINT IDM_OPEN_BOTS = 1002;
constexpr UINT IDM_PAUSE_ALL = 1003;
constexpr UINT IDM_QUIT = 1004;
const wchar_t* kRunRegKey = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const wchar_t* kRunRegName = L"MomongaCode";

std::wstring utf8_to_wide(const std::string& s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

std::string wide_to_utf8(const std::wstring& s) {
    if (s.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n, nullptr, nullptr);
    return out;
}

std::string json_escape(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        switch (c) {
            case '\\': out += "\\\\"; break;
            case '"':  out += "\\\""; break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default: out += static_cast<char>(c); break;
        }
    }
    out += "\"";
    return out;
}

std::string json_get_string(const std::string& json, const char* key) {
    std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return {};
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return {};
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    if (pos >= json.size() || json[pos] != '"') return {};
    ++pos;
    std::string out;
    while (pos < json.size() && json[pos] != '"') {
        if (json[pos] == '\\' && pos + 1 < json.size()) {
            ++pos;
            char esc = json[pos];
            if (esc == 'n') out.push_back('\n');
            else if (esc == 'r') out.push_back('\r');
            else if (esc == 't') out.push_back('\t');
            else out.push_back(esc);
        } else {
            out.push_back(json[pos]);
        }
        ++pos;
    }
    return out;
}

int json_get_int(const std::string& json, const char* key) {
    std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return 0;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return 0;
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    return std::atoi(json.c_str() + pos);
}

bool json_get_bool(const std::string& json, const char* key) {
    std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return false;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return false;
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
    return json.compare(pos, 4, "true") == 0;
}

bool get_launch_at_login() {
    HKEY hkey = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRunRegKey, 0, KEY_READ, &hkey) != ERROR_SUCCESS) return false;
    DWORD type = 0;
    DWORD size = 0;
    LONG r = RegQueryValueExW(hkey, kRunRegName, nullptr, &type, nullptr, &size);
    RegCloseKey(hkey);
    return r == ERROR_SUCCESS && type == REG_SZ && size > 0;
}

bool set_launch_at_login(bool enabled) {
    HKEY hkey = nullptr;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, kRunRegKey, 0, nullptr, 0, KEY_WRITE, nullptr, &hkey, nullptr) != ERROR_SUCCESS) {
        return false;
    }
    if (!enabled) {
        RegDeleteValueW(hkey, kRunRegName);
        RegCloseKey(hkey);
        return false;
    }
    wchar_t exe[MAX_PATH] = {};
    DWORD n = GetModuleFileNameW(nullptr, exe, MAX_PATH);
    if (n == 0) {
        RegCloseKey(hkey);
        return false;
    }
    std::wstring val = L"\"" + std::wstring(exe, n) + L"\" --minimized";
    LONG r = RegSetValueExW(hkey, kRunRegName, 0, REG_SZ,
                            reinterpret_cast<const BYTE*>(val.c_str()),
                            static_cast<DWORD>((val.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(hkey);
    return r == ERROR_SUCCESS;
}

std::wstring pick_folder_dialog(HWND owner, const std::wstring& initial) {
    std::wstring picked;
    IFileOpenDialog* dlg = nullptr;
    if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_ALL, IID_IFileOpenDialog, reinterpret_cast<void**>(&dlg))) && dlg) {
        DWORD opts = 0;
        if (SUCCEEDED(dlg->GetOptions(&opts))) {
            dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        }
        if (!initial.empty()) {
            IShellItem* init_item = nullptr;
            if (SUCCEEDED(SHCreateItemFromParsingName(initial.c_str(), nullptr, IID_IShellItem, reinterpret_cast<void**>(&init_item))) && init_item) {
                dlg->SetFolder(init_item);
                init_item->Release();
            }
        }
        if (SUCCEEDED(dlg->Show(owner))) {
            IShellItem* res = nullptr;
            if (SUCCEEDED(dlg->GetResult(&res)) && res) {
                PWSTR path = nullptr;
                if (SUCCEEDED(res->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
                    picked = path;
                    CoTaskMemFree(path);
                }
                res->Release();
            }
        }
        dlg->Release();
    }
    return picked;
}

void update_tray_icon(HWND hwnd) {
    const bool want = (g_active_bots > 0 || g_pending_approvals > 0);
    NOTIFYICONDATAW nid{};
    nid.cbSize = sizeof(nid);
    nid.hWnd = hwnd;
    nid.uID = 1;
    if (want) {
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = WM_MOMONGA_TRAY;
        nid.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
        std::wstring tip = g_pending_approvals > 0
            ? (L"MomongaCode - " + std::to_wstring(g_pending_approvals) + L" pending approval(s)")
            : (L"MomongaCode - " + std::to_wstring(g_active_bots) + L" active bot(s)");
        wcsncpy(nid.szTip, tip.c_str(), 127);
        if (!g_tray_added) {
            Shell_NotifyIconW(NIM_ADD, &nid);
            g_tray_added = true;
        } else {
            Shell_NotifyIconW(NIM_MODIFY, &nid);
        }
    } else if (g_tray_added) {
        Shell_NotifyIconW(NIM_DELETE, &nid);
        g_tray_added = false;
    }
}

void show_tray_balloon(HWND hwnd, const std::wstring& title, const std::wstring& body) {
    if (!g_tray_added) return;
    NOTIFYICONDATAW nid{};
    nid.cbSize = sizeof(nid);
    nid.hWnd = hwnd;
    nid.uID = 1;
    nid.uFlags = NIF_INFO;
    nid.dwInfoFlags = NIIF_INFO;
    wcsncpy(nid.szInfoTitle, title.c_str(), 63);
    wcsncpy(nid.szInfo, body.c_str(), 255);
    Shell_NotifyIconW(NIM_MODIFY, &nid);
}

// ---------------------------------------------------------------------------
// Minimal self-contained WebView2 COM ABI (loads WebView2Loader.dll at runtime)
// Works cleanly under both MinGW/zig c++ and MSVC without requiring NuGet SDK.
// ---------------------------------------------------------------------------
struct EventRegistrationToken { int64_t value; };

struct ICoreWebView2;
struct ICoreWebView2Controller;
struct ICoreWebView2Environment;
struct ICoreWebView2WebMessageReceivedEventArgs;
struct ICoreWebView2NewWindowRequestedEventArgs;

static const GUID kIID_WebMessageReceivedHandler = {0x57213f19, 0x00e6, 0x49fa, {0x8e, 0x07, 0x89, 0x8e, 0xa0, 0x1e, 0xcb, 0xd2}};
static const GUID kIID_NewWindowRequestedHandler = {0xd4c185fe, 0xc81c, 0x4989, {0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51}};
static const GUID kIID_CreateEnvCompletedHandler = {0x4e8a3389, 0xc9d8, 0x4bd2, {0xb6, 0xb5, 0x12, 0x4f, 0xee, 0x6c, 0xc1, 0x4d}};
static const GUID kIID_CreateControllerCompletedHandler = {0x6c4819f3, 0xc9b7, 0x4260, {0x81, 0x27, 0xc9, 0xf5, 0xbd, 0xe7, 0xf6, 0x8c}};

struct ICoreWebView2AddScriptCompleted : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, LPCWSTR id) = 0;
};

struct ICoreWebView2ExecuteScriptCompleted : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, LPCWSTR resultObjectAsJson) = 0;
};

struct ICoreWebView2WebMessageReceivedEventHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* sender, ICoreWebView2WebMessageReceivedEventArgs* args) = 0;
};

struct ICoreWebView2NewWindowRequestedEventHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* sender, ICoreWebView2NewWindowRequestedEventArgs* args) = 0;
};

struct ICoreWebView2CreateControllerCompletedHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, ICoreWebView2Controller* createdController) = 0;
};

struct ICoreWebView2CreateEnvironmentCompletedHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, ICoreWebView2Environment* createdEnvironment) = 0;
};

struct ICoreWebView2WebMessageReceivedEventArgs : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Source(LPWSTR* source) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_WebMessageAsJson(LPWSTR* webMessageAsJson) = 0;
    virtual HRESULT STDMETHODCALLTYPE TryGetWebMessageAsString(LPWSTR* webMessageAsString) = 0;
};

struct ICoreWebView2NewWindowRequestedEventArgs : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Uri(LPWSTR* uri) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_NewWindow(ICoreWebView2* newWindow) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_NewWindow(ICoreWebView2** newWindow) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_Handled(BOOL handled) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_Handled(BOOL* handled) = 0;
};

struct ICoreWebView2 : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Settings(IUnknown** settings) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_Source(LPWSTR* uri) = 0;
    virtual HRESULT STDMETHODCALLTYPE Navigate(LPCWSTR uri) = 0;
    virtual HRESULT STDMETHODCALLTYPE NavigateToString(LPCWSTR htmlContent) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_NavigationStarting(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_NavigationStarting(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_ContentLoading(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_ContentLoading(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_SourceChanged(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_SourceChanged(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_HistoryChanged(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_HistoryChanged(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_NavigationCompleted(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_NavigationCompleted(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_FrameNavigationStarting(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_FrameNavigationStarting(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_FrameNavigationCompleted(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_FrameNavigationCompleted(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_ScriptDialogOpening(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_ScriptDialogOpening(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_PermissionRequested(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_PermissionRequested(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_ProcessFailed(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_ProcessFailed(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE AddScriptToExecuteOnDocumentCreated(LPCWSTR javaScript, ICoreWebView2AddScriptCompleted* handler) = 0;
    virtual HRESULT STDMETHODCALLTYPE RemoveScriptToExecuteOnDocumentCreated(LPCWSTR id) = 0;
    virtual HRESULT STDMETHODCALLTYPE ExecuteScript(LPCWSTR javaScript, ICoreWebView2ExecuteScriptCompleted* handler) = 0;
    virtual HRESULT STDMETHODCALLTYPE CapturePreview(int, IUnknown*, IUnknown*) = 0;
    virtual HRESULT STDMETHODCALLTYPE Reload() = 0;
    virtual HRESULT STDMETHODCALLTYPE PostWebMessageAsJson(LPCWSTR webMessageAsJson) = 0;
    virtual HRESULT STDMETHODCALLTYPE PostWebMessageAsString(LPCWSTR webMessageAsString) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_WebMessageReceived(ICoreWebView2WebMessageReceivedEventHandler* handler, EventRegistrationToken* token) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_WebMessageReceived(EventRegistrationToken token) = 0;
    virtual HRESULT STDMETHODCALLTYPE CallDevToolsProtocolMethod(LPCWSTR, LPCWSTR, IUnknown*) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_BrowserProcessId(UINT32*) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_CanGoBack(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_CanGoForward(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE GoBack() = 0;
    virtual HRESULT STDMETHODCALLTYPE GoForward() = 0;
    virtual HRESULT STDMETHODCALLTYPE GetDevToolsProtocolEventReceiver(LPCWSTR, IUnknown**) = 0;
    virtual HRESULT STDMETHODCALLTYPE Stop() = 0;
    virtual HRESULT STDMETHODCALLTYPE add_NewWindowRequested(ICoreWebView2NewWindowRequestedEventHandler* handler, EventRegistrationToken* token) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_NewWindowRequested(EventRegistrationToken token) = 0;
};

struct ICoreWebView2Controller : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_IsVisible(BOOL* isVisible) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_IsVisible(BOOL isVisible) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_Bounds(RECT* bounds) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_Bounds(RECT bounds) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_ZoomFactor(double* zoomFactor) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_ZoomFactor(double zoomFactor) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_ZoomFactorChanged(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_ZoomFactorChanged(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE SetBoundsAndZoomFactor(RECT bounds, double zoomFactor) = 0;
    virtual HRESULT STDMETHODCALLTYPE MoveFocus(int reason) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_MoveFocusRequested(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_MoveFocusRequested(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_GotFocus(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_GotFocus(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_LostFocus(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_LostFocus(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE add_AcceleratorKeyPressed(IUnknown*, EventRegistrationToken*) = 0;
    virtual HRESULT STDMETHODCALLTYPE remove_AcceleratorKeyPressed(EventRegistrationToken) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_ParentWindow(HWND* parentWindow) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_ParentWindow(HWND parentWindow) = 0;
    virtual HRESULT STDMETHODCALLTYPE NotifyParentWindowPositionChanged() = 0;
    virtual HRESULT STDMETHODCALLTYPE Close() = 0;
    virtual HRESULT STDMETHODCALLTYPE get_CoreWebView2(ICoreWebView2** coreWebView2) = 0;
};

struct ICoreWebView2Environment : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE CreateCoreWebView2Controller(HWND parentWindow, ICoreWebView2CreateControllerCompletedHandler* handler) = 0;
};

using CreateCoreWebView2EnvFn = HRESULT(STDAPICALLTYPE*)(PCWSTR, PCWSTR, IUnknown*, ICoreWebView2CreateEnvironmentCompletedHandler*);

ICoreWebView2Controller* g_controller = nullptr;
ICoreWebView2* g_webview = nullptr;

const wchar_t* kBridgeJs =
    L"(function(){if(window.momongaDesktop)return;"
    L"if(window.location.protocol!=='http:'||window.location.hostname!=='127.0.0.1')return;"
    L"var p={},s=1;"
    L"window.__momongaBridgeReply=function(i,v){var f=p[i];if(f){delete p[i];f(v);}};"
    L"window.momongaDesktop={isDesktop:true,platform:'win32',"
    L"pickFolder:function(init){return new Promise(function(r){var i=String(s++);p[i]=r;window.chrome.webview.postMessage({action:'pickFolder',id:i,initialPath:init||''});});},"
    L"openExternal:function(u){window.chrome.webview.postMessage({action:'openExternal',url:String(u||'')});},"
    L"revealPath:function(path){window.chrome.webview.postMessage({action:'revealPath',path:String(path||'')});},"
    L"copyText:function(t){window.chrome.webview.postMessage({action:'copyText',text:String(t||'')});return true;},"
    L"notify:function(title,body){window.chrome.webview.postMessage({action:'notify',title:String(title||''),body:String(body||'')});},"
    L"setBotBadge:function(a,b){window.chrome.webview.postMessage({action:'setBotBadge',activeBots:Number(a||0),pendingApprovals:Number(b||0)});},"
    L"setLaunchAtLogin:function(e){return new Promise(function(r){var i=String(s++);p[i]=r;window.chrome.webview.postMessage({action:'setLaunchAtLogin',id:i,enabled:Boolean(e)});});},"
    L"getLaunchAtLogin:function(){return new Promise(function(r){var i=String(s++);p[i]=r;window.chrome.webview.postMessage({action:'getLaunchAtLogin',id:i});});},"
    L"restartServer:function(){window.chrome.webview.postMessage({action:'restartServer'});}};"
    L"})();";

void reply_bridge(const std::string& id, const std::string& raw_json) {
    if (!g_webview) return;
    std::string js = "window.__momongaBridgeReply(" + json_escape(id) + "," + raw_json + ");";
    g_webview->ExecuteScript(utf8_to_wide(js).c_str(), nullptr);
}

bool is_allowed_source(LPCWSTR src) {
    if (!src) return false;
    std::string s = wide_to_utf8(src);
    std::string origin = g_launcher.origin();
    if (origin.empty()) return false;
    return s == origin || s.rfind(origin + "/", 0) == 0 || s.rfind(origin + "#", 0) == 0;
}

class WebMessageHandler final : public ICoreWebView2WebMessageReceivedEventHandler {
    LONG refs_ = 1;
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, kIID_WebMessageReceivedHandler)) {
            *ppv = this;
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&refs_)); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (r == 0) delete this;
        return static_cast<ULONG>(r);
    }
    HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) override {
        LPWSTR src = nullptr;
        args->get_Source(&src);
        bool ok_src = is_allowed_source(src);
        if (src) CoTaskMemFree(src);
        if (!ok_src) return S_OK;

        LPWSTR raw_w = nullptr;
        if (FAILED(args->get_WebMessageAsJson(&raw_w)) || !raw_w) return S_OK;
        std::string msg = wide_to_utf8(raw_w);
        CoTaskMemFree(raw_w);

        std::string action = json_get_string(msg, "action");
        if (action == "pickFolder") {
            std::string id = json_get_string(msg, "id");
            std::wstring picked = pick_folder_dialog(g_hwnd, utf8_to_wide(json_get_string(msg, "initialPath")));
            reply_bridge(id, picked.empty() ? "null" : json_escape(wide_to_utf8(picked)));
        } else if (action == "openExternal") {
            std::string url = json_get_string(msg, "url");
            if (url.rfind("https://", 0) == 0 || url.rfind("http://", 0) == 0) {
                ShellExecuteW(g_hwnd, L"open", utf8_to_wide(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            }
        } else if (action == "revealPath") {
            std::wstring path = utf8_to_wide(json_get_string(msg, "path"));
            if (!path.empty()) {
                std::wstring params = L"/select,\"" + path + L"\"";
                ShellExecuteW(g_hwnd, L"open", L"explorer.exe", params.c_str(), nullptr, SW_SHOWNORMAL);
            }
        } else if (action == "copyText") {
            std::wstring text = utf8_to_wide(json_get_string(msg, "text"));
            if (OpenClipboard(g_hwnd)) {
                EmptyClipboard();
                SIZE_T bytes = (text.size() + 1) * sizeof(wchar_t);
                HGLOBAL hMem = GlobalAlloc(GMEM_MOVEABLE, bytes);
                if (hMem) {
                    void* dst = GlobalLock(hMem);
                    if (dst) {
                        std::memcpy(dst, text.c_str(), bytes);
                        GlobalUnlock(hMem);
                        SetClipboardData(CF_UNICODETEXT, hMem);
                    }
                }
                CloseClipboard();
            }
        } else if (action == "notify") {
            show_tray_balloon(g_hwnd, utf8_to_wide(json_get_string(msg, "title")), utf8_to_wide(json_get_string(msg, "body")));
        } else if (action == "setBotBadge") {
            g_active_bots = json_get_int(msg, "activeBots");
            g_pending_approvals = json_get_int(msg, "pendingApprovals");
            update_tray_icon(g_hwnd);
        } else if (action == "getLaunchAtLogin") {
            reply_bridge(json_get_string(msg, "id"), get_launch_at_login() ? "true" : "false");
        } else if (action == "setLaunchAtLogin") {
            bool saved = set_launch_at_login(json_get_bool(msg, "enabled"));
            reply_bridge(json_get_string(msg, "id"), saved ? "true" : "false");
        } else if (action == "restartServer") {
            std::string err;
            if (g_launcher.start(err, 25000) && g_webview) {
                g_webview->Navigate(utf8_to_wide(g_launcher.tokenized_url()).c_str());
            }
        }
        return S_OK;
    }
};

class NewWindowHandler final : public ICoreWebView2NewWindowRequestedEventHandler {
    LONG refs_ = 1;
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, kIID_NewWindowRequestedHandler)) {
            *ppv = this;
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&refs_)); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (r == 0) delete this;
        return static_cast<ULONG>(r);
    }
    HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) override {
        LPWSTR uri = nullptr;
        if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
            std::wstring u(uri);
            CoTaskMemFree(uri);
            if (u.rfind(L"https://", 0) == 0 || u.rfind(L"http://", 0) == 0) {
                ShellExecuteW(g_hwnd, L"open", u.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            }
            args->put_Handled(TRUE);
        }
        return S_OK;
    }
};

class ControllerCompletedHandler final : public ICoreWebView2CreateControllerCompletedHandler {
    LONG refs_ = 1;
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, kIID_CreateControllerCompletedHandler)) {
            *ppv = this;
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&refs_)); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (r == 0) delete this;
        return static_cast<ULONG>(r);
    }
    HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, ICoreWebView2Controller* controller) override {
        if (FAILED(errorCode) || !controller) {
            ShellExecuteW(g_hwnd, L"open", utf8_to_wide(g_launcher.tokenized_url()).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            return S_OK;
        }
        g_controller = controller;
        g_controller->AddRef();
        RECT bounds{};
        GetClientRect(g_hwnd, &bounds);
        g_controller->put_Bounds(bounds);
        if (SUCCEEDED(g_controller->get_CoreWebView2(&g_webview)) && g_webview) {
            g_using_webview2 = true;
            g_webview->AddScriptToExecuteOnDocumentCreated(kBridgeJs, nullptr);
            EventRegistrationToken tok1{}, tok2{};
            auto* msg_handler = new WebMessageHandler();
            g_webview->add_WebMessageReceived(msg_handler, &tok1);
            msg_handler->Release();
            auto* nw_handler = new NewWindowHandler();
            g_webview->add_NewWindowRequested(nw_handler, &tok2);
            nw_handler->Release();
            g_webview->Navigate(utf8_to_wide(g_launcher.tokenized_url()).c_str());
        }
        return S_OK;
    }
};

class EnvCompletedHandler final : public ICoreWebView2CreateEnvironmentCompletedHandler {
    LONG refs_ = 1;
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, kIID_CreateEnvCompletedHandler)) {
            *ppv = this;
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return static_cast<ULONG>(InterlockedIncrement(&refs_)); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (r == 0) delete this;
        return static_cast<ULONG>(r);
    }
    HRESULT STDMETHODCALLTYPE Invoke(HRESULT errorCode, ICoreWebView2Environment* env) override {
        if (FAILED(errorCode) || !env) {
            ShellExecuteW(g_hwnd, L"open", utf8_to_wide(g_launcher.tokenized_url()).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            return S_OK;
        }
        auto* handler = new ControllerCompletedHandler();
        env->CreateCoreWebView2Controller(g_hwnd, handler);
        handler->Release();
        return S_OK;
    }
};

bool try_init_webview2(HWND hwnd) {
    HMODULE loader = LoadLibraryW(L"WebView2Loader.dll");
    if (!loader) return false;
    auto fn = reinterpret_cast<CreateCoreWebView2EnvFn>(GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions"));
    if (!fn) {
        FreeLibrary(loader);
        return false;
    }
    (void)hwnd;
    auto* handler = new EnvCompletedHandler();
    HRESULT hr = fn(nullptr, nullptr, nullptr, handler);
    handler->Release();
    return SUCCEEDED(hr);
}

void open_tray_menu(HWND hwnd) {
    HMENU menu = CreatePopupMenu();
    AppendMenuW(menu, MF_STRING, IDM_OPEN, L"Open MomongaCode");
    std::wstring appr = L"Pending Approvals (" + std::to_wstring(g_pending_approvals) + L")";
    AppendMenuW(menu, MF_STRING, IDM_OPEN_BOTS, appr.c_str());
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, IDM_PAUSE_ALL, L"Pause All Bots");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, IDM_QUIT, L"Quit MomongaCode");

    POINT pt{};
    GetCursorPos(&pt);
    SetForegroundWindow(hwnd);
    TrackPopupMenu(menu, TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, nullptr);
    DestroyMenu(menu);
}

LRESULT CALLBACK wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_SIZE:
            if (g_controller) {
                RECT bounds{};
                GetClientRect(hwnd, &bounds);
                g_controller->put_Bounds(bounds);
            }
            return 0;
        case WM_TIMER:
            if (wp == TIMER_BOT_POLL && g_launcher.is_running() && !g_poll_in_flight.exchange(true)) {
                std::thread([hwnd]() {
                    auto st = g_launcher.query_desktop_status(1500);
                    auto* copy = new momonga_desktop::DesktopStatus(st);
                    if (!PostMessageW(hwnd, WM_MOMONGA_STATUS, 0, reinterpret_cast<LPARAM>(copy))) {
                        delete copy;
                        g_poll_in_flight = false;
                    }
                }).detach();
            }
            return 0;
        case WM_MOMONGA_STATUS: {
            auto* st = reinterpret_cast<momonga_desktop::DesktopStatus*>(lp);
            g_poll_in_flight = false;
            if (st) {
                if (st->ok) {
                    g_active_bots = st->active_bots;
                    g_pending_approvals = st->pending_approvals;
                    update_tray_icon(hwnd);
                    if (!g_initial_status_checked) {
                        g_initial_status_checked = true;
                        if (g_launched_minimized && g_active_bots == 0 && g_pending_approvals == 0) {
                            ShowWindow(hwnd, SW_SHOW);
                            SetForegroundWindow(hwnd);
                        }
                    }
                }
                delete st;
            }
            return 0;
        }
        case WM_CLOSE:
            if (g_active_bots > 0 || g_pending_approvals > 0) {
                int r = MessageBoxW(
                    hwnd,
                    L"Bots are still active.\n\nYes: Hide to system tray\nNo: Pause all bots and quit\nCancel: Stay open",
                    L"MomongaCode",
                    MB_YESNOCANCEL | MB_ICONQUESTION);
                if (r == IDYES) {
                    ShowWindow(hwnd, SW_HIDE);
                    return 0;
                }
                if (r == IDNO) {
                    g_launcher.post_pause_all();
                    g_active_bots = 0;
                    update_tray_icon(hwnd);
                    break;
                }
                return 0;
            }
            break;
        case WM_MOMONGA_TRAY:
            if (lp == WM_LBUTTONDBLCLK || lp == WM_LBUTTONUP) {
                ShowWindow(hwnd, SW_SHOW);
                SetForegroundWindow(hwnd);
            } else if (lp == WM_RBUTTONUP) {
                open_tray_menu(hwnd);
            }
            return 0;
        case WM_COMMAND:
            switch (LOWORD(wp)) {
                case IDM_OPEN:
                    ShowWindow(hwnd, SW_SHOW);
                    SetForegroundWindow(hwnd);
                    return 0;
                case IDM_OPEN_BOTS:
                    ShowWindow(hwnd, SW_SHOW);
                    SetForegroundWindow(hwnd);
                    if (g_webview) {
                        g_webview->ExecuteScript(L"document.querySelector('#mode-bot-btn')?.click();", nullptr);
                    }
                    return 0;
                case IDM_PAUSE_ALL:
                    std::thread([hwnd]() {
                        g_launcher.post_pause_all();
                        auto* st = new momonga_desktop::DesktopStatus{true, true, 0, 0, 0, 0};
                        if (!PostMessageW(hwnd, WM_MOMONGA_STATUS, 0, reinterpret_cast<LPARAM>(st))) {
                            delete st;
                        }
                    }).detach();
                    return 0;
                case IDM_QUIT:
                    g_active_bots = 0;
                    g_pending_approvals = 0;
                    update_tray_icon(hwnd);
                    DestroyWindow(hwnd);
                    return 0;
                default:
                    break;
            }
            break;
        case WM_DESTROY:
            KillTimer(hwnd, TIMER_BOT_POLL);
            if (g_tray_added) {
                g_active_bots = 0;
                g_pending_approvals = 0;
                update_tray_icon(hwnd);
            }
            if (g_webview) { g_webview->Release(); g_webview = nullptr; }
            if (g_controller) { g_controller->Close(); g_controller->Release(); g_controller = nullptr; }
            g_launcher.stop();
            PostQuitMessage(0);
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

} // namespace

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE, PWSTR cmdLine, int nCmdShow) {
    if (cmdLine && wcsstr(cmdLine, L"--smoke-test") != nullptr) {
        return momonga_desktop::ServerLauncher::run_smoke_test();
    }
    if (cmdLine && wcsstr(cmdLine, L"--minimized") != nullptr) {
        g_launched_minimized = true;
    }
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    std::string err;
    if (!g_launcher.start(err, 25000)) {
        MessageBoxW(nullptr, utf8_to_wide(err).c_str(), L"MomongaCode failed to start", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 1;
    }

    WNDCLASSW wc{};
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = hInst;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.lpszClassName = L"MomongaCodeDesktop";
    RegisterClassW(&wc);

    g_hwnd = CreateWindowExW(0, wc.lpszClassName, L"MomongaCode", WS_OVERLAPPEDWINDOW,
                             CW_USEDEFAULT, CW_USEDEFAULT, 1280, 820, nullptr, nullptr, hInst, nullptr);
    if (!g_launched_minimized) {
        ShowWindow(g_hwnd, nCmdShow);
    }

    if (!try_init_webview2(g_hwnd)) {
        ShellExecuteW(g_hwnd, L"open", utf8_to_wide(g_launcher.tokenized_url()).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }
    SetTimer(g_hwnd, TIMER_BOT_POLL, 5000, nullptr);

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    g_launcher.stop();
    CoUninitialize();
    return 0;
}
