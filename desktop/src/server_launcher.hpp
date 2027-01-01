#pragma once

#include <cstdint>
#include <mutex>
#include <string>

namespace momonga_desktop {

struct DesktopStatus {
    bool ok = false;
    bool paused_all = false;
    int active_bots = 0;
    int running_bot_runs = 0;
    int pending_approvals = 0;
    int unread_inbox = 0;
};

class ServerLauncher {
public:
    ServerLauncher() = default;
    ~ServerLauncher();

    ServerLauncher(const ServerLauncher&) = delete;
    ServerLauncher& operator=(const ServerLauncher&) = delete;

    bool start(std::string& err_out, int timeout_ms = 25000);
    void stop();
    bool is_running() const;

    uint16_t port() const;
    std::string base_url() const;
    std::string tokenized_url() const;
    std::string binary_path() const;
    std::string origin() const;

    DesktopStatus query_desktop_status(int timeout_ms = 1500) const;
    bool post_pause_all() const;

    static std::string find_momonga_binary();
    static uint16_t allocate_free_loopback_port();
    static std::string generate_token_hex(std::size_t bytes = 32);
    static int run_smoke_test();

    static bool http_request_local(uint16_t port,
                                   const std::string& method,
                                   const std::string& path,
                                   const std::string& bearer_token,
                                   const std::string& body,
                                   int& status_out,
                                   std::string& body_out,
                                   int timeout_ms = 2000);

private:
    bool is_running_locked() const;
    void stop_locked();

    mutable std::mutex mu_;
    std::string binary_path_;
    std::string token_;
    uint16_t port_ = 0;
#if defined(_WIN32)
    mutable void* proc_handle_ = nullptr;
    void* job_handle_ = nullptr;
#else
    mutable int pid_ = -1;
#endif
};

} // namespace momonga_desktop
