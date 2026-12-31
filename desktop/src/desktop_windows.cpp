#include "server_launcher.hpp"

#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>

#include <cstring>
#include <string>

#if defined(PHOLLAMA_HAS_WEBVIEW2) || defined(MOMONGA_HAS_WEBVIEW2)
#include <wrl.h>
#include "WebView2.h"
using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
#endif

namespace {

momonga_desktop::ServerLauncher g_launcher;
int g_active_bots = 0;

constexpr UINT WM_MOMONGA_TRAY = WM_APP + 10;

LRESULT CALLBACK wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_CLOSE:
            if (g_active_bots > 0) {
                ShowWindow(hwnd, SW_HIDE);
                return 0;
            }
            break;
        case WM_MOMONGA_TRAY:
            if (lp == WM_LBUTTONDBLCLK || lp == WM_LBUTTONUP) {
                ShowWindow(hwnd, SW_SHOW);
                SetForegroundWindow(hwnd);
            }
            return 0;
        case WM_DESTROY:
            g_launcher.stop();
            PostQuitMessage(0);
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

} // namespace

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE, LPSTR cmdLine, int nCmdShow) {
    if (cmdLine && std::strstr(cmdLine, "--smoke-test") != nullptr) {
        return momonga_desktop::ServerLauncher::run_smoke_test();
    }
    std::string err;
    if (!g_launcher.start(err, 25000)) {
        MessageBoxA(nullptr, err.c_str(), "MomongaCode failed to start", MB_ICONERROR | MB_OK);
        return 1;
    }

    WNDCLASSW wc{};
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = hInst;
    wc.lpszClassName = L"MomongaCodeDesktop";
    RegisterClassW(&wc);

    HWND hwnd = CreateWindowExW(0, wc.lpszClassName, L"MomongaCode", WS_OVERLAPPEDWINDOW,
                                CW_USEDEFAULT, CW_USEDEFAULT, 1280, 820, nullptr, nullptr, hInst, nullptr);
    ShowWindow(hwnd, nCmdShow);

    // WebView2 integration is enabled when built with MOMONGA_HAS_WEBVIEW2=1;
    // otherwise fall back gracefully to the system browser (mirroring Phollama).
#if !defined(MOMONGA_HAS_WEBVIEW2)
    ShellExecuteA(hwnd, "open", g_launcher.tokenized_url().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
#endif

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    g_launcher.stop();
    return 0;
}
