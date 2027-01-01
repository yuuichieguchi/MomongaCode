#include "server_launcher.hpp"

#include <glib-unix.h>
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

#include <dlfcn.h>
#include <unistd.h>

#include <atomic>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>

namespace {

momonga_desktop::ServerLauncher g_launcher;
GtkWidget* g_window = nullptr;
WebKitWebView* g_webview = nullptr;
int g_active_bots = 0;
int g_pending_approvals = 0;
bool g_launched_minimized = false;
bool g_initial_status_checked = false;
bool g_tray_active = false;
bool g_force_quit = false;
std::atomic<bool> g_restart_in_flight{false};
std::atomic<bool> g_poll_in_flight{false};

// Dynamic tray support via libayatana-appindicator3 / libappindicator3 (no hard link dep)
struct AppIndicatorApi {
    void* handle = nullptr;
    void* (*create)(const char*, const char*, int) = nullptr;
    void (*set_status)(void*, int) = nullptr;
    void (*set_menu)(void*, GtkMenu*) = nullptr;
    void (*set_label)(void*, const char*, const char*) = nullptr;
    bool loaded() const { return create && set_status && set_menu; }
};
AppIndicatorApi g_indicator_api;
void* g_indicator = nullptr;
GtkWidget* g_indicator_menu = nullptr;
GtkWidget* g_menu_approvals = nullptr;

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
GtkStatusIcon* g_status_icon = nullptr;
#pragma GCC diagnostic pop

// Optional desktop notifications via libnotify
struct NotifyApi {
    void* handle = nullptr;
    gboolean (*init)(const char*) = nullptr;
    void* (*notification_new)(const char*, const char*, const char*) = nullptr;
    gboolean (*notification_show)(void*, GError**) = nullptr;
    bool initialized = false;
};
NotifyApi g_notify_api;

std::string html_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (char c : s) {
        switch (c) {
            case '&': out += "&amp;"; break;
            case '<': out += "&lt;"; break;
            case '>': out += "&gt;"; break;
            case '"': out += "&quot;"; break;
            default: out.push_back(c); break;
        }
    }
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
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
                break;
        }
    }
    out += "\"";
    return out;
}

std::string self_executable_path() {
    char buf[4096] = {};
    ssize_t n = ::readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    return (n > 0) ? std::string(buf, static_cast<std::size_t>(n)) : std::string();
}

bool is_allowed_uri(const char* uri) {
    if (!uri) return false;
    std::string s(uri);
    if (s == "about:blank" || s.rfind("data:", 0) == 0) return true;
    const std::string origin = g_launcher.origin();
    if (origin.empty()) return false;
    return s == origin || s.rfind(origin + "/", 0) == 0 || s.rfind(origin + "#", 0) == 0 || s.rfind(origin + "?", 0) == 0;
}

std::filesystem::path autostart_path() {
    const char* xdg = std::getenv("XDG_CONFIG_HOME");
    if (xdg && *xdg != '\0') {
        return std::filesystem::path(xdg) / "autostart" / "momongacode.desktop";
    }
    const char* home = std::getenv("HOME");
    return std::filesystem::path(home ? home : ".") / ".config" / "autostart" / "momongacode.desktop";
}

bool get_launch_at_login() {
    return std::filesystem::exists(autostart_path());
}

bool set_launch_at_login(bool enabled) {
    auto p = autostart_path();
    if (!enabled) {
        std::error_code ec;
        std::filesystem::remove(p, ec);
        return false;
    }
    std::string exe = self_executable_path();
    if (exe.empty()) return false;
    std::error_code ec;
    std::filesystem::create_directories(p.parent_path(), ec);
    std::ofstream out(p);
    if (!out) return false;
    out << "[Desktop Entry]\n"
        << "Type=Application\n"
        << "Name=MomongaCode\n"
        << "Exec=\"" << exe << "\" --minimized\n"
        << "X-GNOME-Autostart-enabled=true\n";
    return true;
}

void ensure_notify_loaded() {
    if (g_notify_api.handle) return;
    g_notify_api.handle = dlopen("libnotify.so.4", RTLD_LAZY);
    if (!g_notify_api.handle) return;
    g_notify_api.init = reinterpret_cast<gboolean (*)(const char*)>(dlsym(g_notify_api.handle, "notify_init"));
    g_notify_api.notification_new = reinterpret_cast<void* (*)(const char*, const char*, const char*)>(dlsym(g_notify_api.handle, "notify_notification_new"));
    g_notify_api.notification_show = reinterpret_cast<gboolean (*)(void*, GError**)>(dlsym(g_notify_api.handle, "notify_notification_show"));
    if (g_notify_api.init && g_notify_api.init("MomongaCode")) {
        g_notify_api.initialized = true;
    }
}

void show_desktop_notification(const std::string& title, const std::string& body) {
    ensure_notify_loaded();
    if (!g_notify_api.initialized || !g_notify_api.notification_new || !g_notify_api.notification_show) return;
    void* notif = g_notify_api.notification_new(title.c_str(), body.c_str(), "momongacode");
    if (notif) {
        g_notify_api.notification_show(notif, nullptr);
        g_object_unref(notif);
    }
}

void ensure_indicator_loaded() {
    if (g_indicator_api.handle) return;
    const char* libs[] = {"libayatana-appindicator3.so.1", "libappindicator3.so.1"};
    for (const char* name : libs) {
        void* h = dlopen(name, RTLD_LAZY);
        if (!h) continue;
        g_indicator_api.handle = h;
        g_indicator_api.create = reinterpret_cast<void* (*)(const char*, const char*, int)>(dlsym(h, "app_indicator_new"));
        g_indicator_api.set_status = reinterpret_cast<void (*)(void*, int)>(dlsym(h, "app_indicator_set_status"));
        g_indicator_api.set_menu = reinterpret_cast<void (*)(void*, GtkMenu*)>(dlsym(h, "app_indicator_set_menu"));
        g_indicator_api.set_label = reinterpret_cast<void (*)(void*, const char*, const char*)>(dlsym(h, "app_indicator_set_label"));
        if (g_indicator_api.loaded()) break;
    }
}

void show_main_window() {
    if (!g_window) return;
    gtk_widget_show_all(g_window);
    gtk_window_present(GTK_WINDOW(g_window));
}

void on_tray_open(GtkMenuItem*, gpointer) {
    show_main_window();
}

void on_tray_open_bots(GtkMenuItem*, gpointer) {
    show_main_window();
    if (g_webview) {
        webkit_web_view_run_javascript(g_webview, "document.querySelector('#mode-bot-btn')?.click();", nullptr, nullptr, nullptr);
    }
}

void update_tray();

void on_tray_pause_all(GtkMenuItem*, gpointer) {
    std::thread([]() {
        g_launcher.post_pause_all();
        g_idle_add([](gpointer) -> gboolean {
            g_active_bots = 0;
            update_tray();
            return G_SOURCE_REMOVE;
        }, nullptr);
    }).detach();
}

void on_tray_quit(GtkMenuItem*, gpointer) {
    g_force_quit = true;
    gtk_main_quit();
}

GtkWidget* build_tray_menu() {
    GtkWidget* menu = gtk_menu_new();
    GtkWidget* open_item = gtk_menu_item_new_with_label("Open MomongaCode");
    g_signal_connect(open_item, "activate", G_CALLBACK(on_tray_open), nullptr);
    gtk_menu_shell_append(GTK_MENU_SHELL(menu), open_item);

    std::string appr_label = "Pending Approvals (" + std::to_string(g_pending_approvals) + ")";
    g_menu_approvals = gtk_menu_item_new_with_label(appr_label.c_str());
    g_signal_connect(g_menu_approvals, "activate", G_CALLBACK(on_tray_open_bots), nullptr);
    gtk_menu_shell_append(GTK_MENU_SHELL(menu), g_menu_approvals);

    gtk_menu_shell_append(GTK_MENU_SHELL(menu), gtk_separator_menu_item_new());

    GtkWidget* pause_item = gtk_menu_item_new_with_label("Pause All Bots");
    g_signal_connect(pause_item, "activate", G_CALLBACK(on_tray_pause_all), nullptr);
    gtk_menu_shell_append(GTK_MENU_SHELL(menu), pause_item);

    gtk_menu_shell_append(GTK_MENU_SHELL(menu), gtk_separator_menu_item_new());

    GtkWidget* quit_item = gtk_menu_item_new_with_label("Quit MomongaCode");
    g_signal_connect(quit_item, "activate", G_CALLBACK(on_tray_quit), nullptr);
    gtk_menu_shell_append(GTK_MENU_SHELL(menu), quit_item);

    gtk_widget_show_all(menu);
    return menu;
}

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
void on_status_icon_activate(GtkStatusIcon*, gpointer) {
    show_main_window();
}

void on_status_icon_popup(GtkStatusIcon* icon, guint button, guint activate_time, gpointer) {
    if (!g_indicator_menu) g_indicator_menu = build_tray_menu();
    gtk_menu_popup(GTK_MENU(g_indicator_menu), nullptr, nullptr, gtk_status_icon_position_menu, icon, button, activate_time);
}
#pragma GCC diagnostic pop

void update_tray() {
    const bool want = (g_active_bots > 0 || g_pending_approvals > 0);
    if (want) {
        if (!g_indicator_menu) {
            g_indicator_menu = build_tray_menu();
        } else if (g_menu_approvals) {
            std::string appr_label = "Pending Approvals (" + std::to_string(g_pending_approvals) + ")";
            gtk_menu_item_set_label(GTK_MENU_ITEM(g_menu_approvals), appr_label.c_str());
        }
        ensure_indicator_loaded();
        if (g_indicator_api.loaded()) {
            if (!g_indicator) {
                g_indicator = g_indicator_api.create("momongacode", "applications-development", 0);
                g_indicator_api.set_menu(g_indicator, GTK_MENU(g_indicator_menu));
            }
            // APP_INDICATOR_STATUS_ACTIVE = 1
            g_indicator_api.set_status(g_indicator, 1);
            if (g_indicator_api.set_label) {
                std::string label = g_pending_approvals > 0
                    ? ("M·" + std::to_string(g_pending_approvals) + "!")
                    : ("M·" + std::to_string(g_active_bots));
                g_indicator_api.set_label(g_indicator, label.c_str(), "M·99!");
            }
            g_tray_active = true;
            return;
        }
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
        if (!g_status_icon) {
            g_status_icon = gtk_status_icon_new_from_icon_name("applications-development");
            g_signal_connect(g_status_icon, "activate", G_CALLBACK(on_status_icon_activate), nullptr);
            g_signal_connect(g_status_icon, "popup-menu", G_CALLBACK(on_status_icon_popup), nullptr);
        }
        std::string tip = g_pending_approvals > 0
            ? ("MomongaCode — " + std::to_string(g_pending_approvals) + " pending approval(s)")
            : ("MomongaCode — " + std::to_string(g_active_bots) + " active bot(s)");
        gtk_status_icon_set_tooltip_text(g_status_icon, tip.c_str());
        gtk_status_icon_set_visible(g_status_icon, TRUE);
        g_tray_active = gtk_status_icon_is_embedded(g_status_icon);
#pragma GCC diagnostic pop
    } else {
        if (g_indicator && g_indicator_api.set_status) {
            // APP_INDICATOR_STATUS_PASSIVE = 0
            g_indicator_api.set_status(g_indicator, 0);
        }
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
        if (g_status_icon) {
            gtk_status_icon_set_visible(g_status_icon, FALSE);
        }
#pragma GCC diagnostic pop
        g_tray_active = false;
    }
}

void show_error_html(const std::string& err) {
    if (!g_webview) return;
    std::string html =
        "<!doctype html><html><body style='margin:0;height:100vh;display:flex;align-items:center;"
        "justify-content:center;background:#0d1117;color:#f0f6fc;font-family:sans-serif'>"
        "<div style='max-width:480px;padding:28px;border-radius:14px;background:#161b22;border:1px solid #30363d'>"
        "<h2 style='margin:0 0 10px;font-size:18px'>MomongaCode failed to start</h2>"
        "<p style='margin:0;color:#8b949e;font-size:13px;line-height:1.5'>" + html_escape(err) + "</p>"
        "</div></body></html>";
    webkit_web_view_load_html(g_webview, html.c_str(), nullptr);
}

void start_backend_async() {
    if (g_restart_in_flight.exchange(true)) return;
    if (g_webview) {
        webkit_web_view_load_html(
            g_webview,
            "<!doctype html><html><body style='margin:0;height:100vh;display:flex;align-items:center;"
            "justify-content:center;background:#0d1117;color:#f0f6fc;font-family:sans-serif'>"
            "<div style='text-align:center'><div style='font-size:20px;font-weight:600;margin-bottom:8px'>MomongaCode</div>"
            "<div style='font-size:13px;color:#8b949e'>Starting local agent backend...</div></div></body></html>",
            nullptr);
    }
    std::thread([]() {
        std::string err;
        bool ok = g_launcher.start(err, 25000);
        auto* payload = new std::pair<bool, std::string>(ok, ok ? g_launcher.tokenized_url() : err);
        g_idle_add([](gpointer data) -> gboolean {
            auto* res = static_cast<std::pair<bool, std::string>*>(data);
            g_restart_in_flight = false;
            if (g_webview) {
                if (res->first) {
                    webkit_web_view_load_uri(g_webview, res->second.c_str());
                } else {
                    show_main_window();
                    show_error_html(res->second);
                }
            }
            delete res;
            return G_SOURCE_REMOVE;
        }, payload);
    }).detach();
}

gboolean on_poll_tick(gpointer) {
    if (!g_launcher.is_running() || g_poll_in_flight.exchange(true)) return G_SOURCE_CONTINUE;
    std::thread([]() {
        auto st = g_launcher.query_desktop_status(1500);
        auto* copy = new momonga_desktop::DesktopStatus(st);
        g_idle_add([](gpointer data) -> gboolean {
            auto* res = static_cast<momonga_desktop::DesktopStatus*>(data);
            g_poll_in_flight = false;
            if (res->ok) {
                g_active_bots = res->active_bots;
                g_pending_approvals = res->pending_approvals;
                update_tray();
                if (!g_initial_status_checked) {
                    g_initial_status_checked = true;
                    if (g_launched_minimized && g_active_bots == 0 && g_pending_approvals == 0) {
                        show_main_window();
                    }
                }
            }
            delete res;
            return G_SOURCE_REMOVE;
        }, copy);
    }).detach();
    return G_SOURCE_CONTINUE;
}

gboolean on_decide_policy(WebKitWebView*, WebKitPolicyDecision* decision, WebKitPolicyDecisionType type, gpointer) {
    if (type != WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION &&
        type != WEBKIT_POLICY_DECISION_TYPE_NEW_WINDOW_ACTION) {
        return FALSE;
    }
    auto* nav = WEBKIT_NAVIGATION_POLICY_DECISION(decision);
    WebKitNavigationAction* action = webkit_navigation_policy_decision_get_navigation_action(nav);
    WebKitURIRequest* req = webkit_navigation_action_get_request(action);
    const char* uri = req ? webkit_uri_request_get_uri(req) : nullptr;
    if (is_allowed_uri(uri)) {
        return FALSE;
    }
    if (uri && (std::strncmp(uri, "https://", 8) == 0 || std::strncmp(uri, "http://", 7) == 0)) {
        gtk_show_uri_on_window(GTK_WINDOW(g_window), uri, GDK_CURRENT_TIME, nullptr);
    }
    webkit_policy_decision_ignore(decision);
    return TRUE;
}

void on_bridge_message(WebKitUserContentManager*, WebKitJavascriptResult* js_res, gpointer) {
    if (!g_webview || !is_allowed_uri(webkit_web_view_get_uri(g_webview))) return;
    JSCValue* val = webkit_javascript_result_get_js_value(js_res);
    if (!val || !jsc_value_is_object(val)) return;

    JSCValue* act_v = jsc_value_object_get_property(val, "action");
    gchar* act_s = act_v ? jsc_value_to_string(act_v) : nullptr;
    std::string action = act_s ? act_s : "";
    g_free(act_s);
    if (act_v) g_object_unref(act_v);

    if (action == "pickFolder") {
        JSCValue* id_v = jsc_value_object_get_property(val, "id");
        JSCValue* init_v = jsc_value_object_get_property(val, "initialPath");
        gchar* id_s = id_v ? jsc_value_to_string(id_v) : g_strdup("0");
        gchar* init_s = init_v ? jsc_value_to_string(init_v) : nullptr;
        if (id_v) g_object_unref(id_v);
        if (init_v) g_object_unref(init_v);
        GtkWidget* dlg = gtk_file_chooser_dialog_new(
            "Open Folder",
            GTK_WINDOW(g_window),
            GTK_FILE_CHOOSER_ACTION_SELECT_FOLDER,
            "_Cancel", GTK_RESPONSE_CANCEL,
            "_Open", GTK_RESPONSE_ACCEPT,
            nullptr);
        if (init_s && *init_s != '\0' && std::filesystem::exists(init_s)) {
            gtk_file_chooser_set_current_folder(GTK_FILE_CHOOSER(dlg), init_s);
        }
        std::string js;
        if (gtk_dialog_run(GTK_DIALOG(dlg)) == GTK_RESPONSE_ACCEPT) {
            gchar* folder = gtk_file_chooser_get_filename(GTK_FILE_CHOOSER(dlg));
            js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + "," + json_escape(folder ? folder : "") + ");";
            g_free(folder);
        } else {
            js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + ",null);";
        }
        gtk_widget_destroy(dlg);
        g_free(id_s);
        g_free(init_s);
        webkit_web_view_run_javascript(g_webview, js.c_str(), nullptr, nullptr, nullptr);
    } else if (action == "openExternal") {
        JSCValue* url_v = jsc_value_object_get_property(val, "url");
        gchar* url_s = url_v ? jsc_value_to_string(url_v) : nullptr;
        if (url_s && (std::strncmp(url_s, "https://", 8) == 0 || std::strncmp(url_s, "http://", 7) == 0)) {
            gtk_show_uri_on_window(GTK_WINDOW(g_window), url_s, GDK_CURRENT_TIME, nullptr);
        }
        g_free(url_s);
        if (url_v) g_object_unref(url_v);
    } else if (action == "revealPath") {
        JSCValue* path_v = jsc_value_object_get_property(val, "path");
        gchar* path_s = path_v ? jsc_value_to_string(path_v) : nullptr;
        if (path_s && *path_s != '\0' && std::filesystem::exists(path_s)) {
            std::filesystem::path p(path_s);
            std::filesystem::path dir = std::filesystem::is_directory(p) ? p : p.parent_path();
            gchar* uri = g_filename_to_uri(dir.c_str(), nullptr, nullptr);
            if (uri) {
                gtk_show_uri_on_window(GTK_WINDOW(g_window), uri, GDK_CURRENT_TIME, nullptr);
                g_free(uri);
            }
        }
        g_free(path_s);
        if (path_v) g_object_unref(path_v);
    } else if (action == "copyText") {
        JSCValue* txt_v = jsc_value_object_get_property(val, "text");
        gchar* txt_s = txt_v ? jsc_value_to_string(txt_v) : nullptr;
        GtkClipboard* cb = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
        if (cb) {
            gtk_clipboard_set_text(cb, txt_s ? txt_s : "", -1);
            gtk_clipboard_store(cb);
        }
        g_free(txt_s);
        if (txt_v) g_object_unref(txt_v);
    } else if (action == "notify") {
        JSCValue* t_v = jsc_value_object_get_property(val, "title");
        JSCValue* b_v = jsc_value_object_get_property(val, "body");
        gchar* t_s = t_v ? jsc_value_to_string(t_v) : g_strdup("MomongaCode");
        gchar* b_s = b_v ? jsc_value_to_string(b_v) : g_strdup("");
        show_desktop_notification(t_s ? t_s : "MomongaCode", b_s ? b_s : "");
        g_free(t_s);
        g_free(b_s);
        if (t_v) g_object_unref(t_v);
        if (b_v) g_object_unref(b_v);
    } else if (action == "setBotBadge") {
        JSCValue* ab = jsc_value_object_get_property(val, "activeBots");
        JSCValue* pa = jsc_value_object_get_property(val, "pendingApprovals");
        if (ab) { g_active_bots = static_cast<int>(jsc_value_to_int32(ab)); g_object_unref(ab); }
        if (pa) { g_pending_approvals = static_cast<int>(jsc_value_to_int32(pa)); g_object_unref(pa); }
        update_tray();
    } else if (action == "getLaunchAtLogin" || action == "setLaunchAtLogin") {
        JSCValue* id_v = jsc_value_object_get_property(val, "id");
        gchar* id_s = id_v ? jsc_value_to_string(id_v) : g_strdup("0");
        if (id_v) g_object_unref(id_v);
        bool saved = action == "getLaunchAtLogin" ? get_launch_at_login() : false;
        if (action == "setLaunchAtLogin") {
            JSCValue* en_v = jsc_value_object_get_property(val, "enabled");
            saved = set_launch_at_login(en_v && jsc_value_to_boolean(en_v));
            if (en_v) g_object_unref(en_v);
        }
        std::string js = "window.__momongaBridgeReply(" + json_escape(id_s ? id_s : "0") + "," + (saved ? "true" : "false") + ");";
        g_free(id_s);
        webkit_web_view_run_javascript(g_webview, js.c_str(), nullptr, nullptr, nullptr);
    } else if (action == "restartServer") {
        start_backend_async();
    }
}

gboolean on_delete_event(GtkWidget* widget, GdkEvent*, gpointer) {
    if (g_force_quit) return FALSE;
    if (g_active_bots > 0 || g_pending_approvals > 0) {
        if (g_tray_active) {
            gtk_widget_hide(widget);
            return TRUE;
        }
        GtkWidget* dlg = gtk_message_dialog_new(
            GTK_WINDOW(widget),
            GTK_DIALOG_MODAL,
            GTK_MESSAGE_QUESTION,
            GTK_BUTTONS_NONE,
            "Bots are still active");
        gtk_message_dialog_format_secondary_text(
            GTK_MESSAGE_DIALOG(dlg),
            "No system tray is available in this desktop session. Pause all bots and quit, or cancel to keep MomongaCode open.");
        gtk_dialog_add_button(GTK_DIALOG(dlg), "Cancel", GTK_RESPONSE_CANCEL);
        gtk_dialog_add_button(GTK_DIALOG(dlg), "Stop Bots & Quit", GTK_RESPONSE_OK);
        gint resp = gtk_dialog_run(GTK_DIALOG(dlg));
        gtk_widget_destroy(dlg);
        if (resp == GTK_RESPONSE_OK) {
            g_launcher.post_pause_all();
            return FALSE;
        }
        return TRUE;
    }
    return FALSE;
}

gboolean on_unix_signal(gpointer) {
    g_force_quit = true;
    g_launcher.stop();
    gtk_main_quit();
    return G_SOURCE_REMOVE;
}

} // namespace

int main(int argc, char** argv) {
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--smoke-test") == 0) {
            return momonga_desktop::ServerLauncher::run_smoke_test();
        }
        if (std::strcmp(argv[i], "--minimized") == 0) {
            g_launched_minimized = true;
        }
    }
    gtk_init(&argc, &argv);
    g_unix_signal_add(SIGTERM, on_unix_signal, nullptr);
    g_unix_signal_add(SIGINT, on_unix_signal, nullptr);

    g_window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(g_window), "MomongaCode");
    gtk_window_set_default_size(GTK_WINDOW(g_window), 1280, 820);
    g_signal_connect(g_window, "delete-event", G_CALLBACK(on_delete_event), nullptr);
    g_signal_connect(g_window, "destroy", G_CALLBACK(gtk_main_quit), nullptr);

    WebKitUserContentManager* ucm = webkit_user_content_manager_new();
    webkit_user_content_manager_register_script_message_handler(ucm, "momongaBridge");
    g_signal_connect(ucm, "script-message-received::momongaBridge", G_CALLBACK(on_bridge_message), nullptr);

    const char* bridge_js =
        "(function(){if(window.momongaDesktop)return;"
        "if(window.location.protocol!=='http:'||window.location.hostname!=='127.0.0.1')return;"
        "var p={},s=1;"
        "window.__momongaBridgeReply=function(i,v){var f=p[i];if(f){delete p[i];f(v);}};"
        "window.momongaDesktop={isDesktop:true,platform:'linux',"
        "pickFolder:function(init){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'pickFolder',id:i,initialPath:init||''});});},"
        "openExternal:function(u){window.webkit.messageHandlers.momongaBridge.postMessage({action:'openExternal',url:String(u||'')});},"
        "revealPath:function(path){window.webkit.messageHandlers.momongaBridge.postMessage({action:'revealPath',path:String(path||'')});},"
        "copyText:function(t){window.webkit.messageHandlers.momongaBridge.postMessage({action:'copyText',text:String(t||'')});return true;},"
        "notify:function(title,body){window.webkit.messageHandlers.momongaBridge.postMessage({action:'notify',title:String(title||''),body:String(body||'')});},"
        "setBotBadge:function(a,b){window.webkit.messageHandlers.momongaBridge.postMessage({action:'setBotBadge',activeBots:Number(a||0),pendingApprovals:Number(b||0)});},"
        "setLaunchAtLogin:function(e){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'setLaunchAtLogin',id:i,enabled:Boolean(e)});});},"
        "getLaunchAtLogin:function(){return new Promise(function(r){var i=String(s++);p[i]=r;window.webkit.messageHandlers.momongaBridge.postMessage({action:'getLaunchAtLogin',id:i});});},"
        "restartServer:function(){window.webkit.messageHandlers.momongaBridge.postMessage({action:'restartServer'});}};"
        "})();";
    WebKitUserScript* script = webkit_user_script_new(bridge_js, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, nullptr, nullptr);
    webkit_user_content_manager_add_script(ucm, script);
    webkit_user_script_unref(script);

    g_webview = WEBKIT_WEB_VIEW(webkit_web_view_new_with_user_content_manager(ucm));
    g_signal_connect(g_webview, "decide-policy", G_CALLBACK(on_decide_policy), nullptr);
    gtk_container_add(GTK_CONTAINER(g_window), GTK_WIDGET(g_webview));

    if (!g_launched_minimized) {
        gtk_widget_show_all(g_window);
    }

    start_backend_async();
    g_timeout_add_seconds(5, on_poll_tick, nullptr);

    gtk_main();
    g_launcher.stop();
    return 0;
}
