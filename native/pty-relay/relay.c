#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#ifdef __APPLE__
int openpty(int *, int *, char *, struct termios *, struct winsize *);
#else
#include <pty.h>
#endif

#define PROGRAM_NAME "momonga-pty-relay"
#define EXIT_USAGE 64
#define EXIT_NOT_STARTED 126
#define EXIT_PROTOCOL 2
#define EXIT_COMMAND_NOT_FOUND 127

#define FRAME_HEADER_BYTES 5
#define FRAME_MAX_BYTES 1048576
#define INPUT_QUEUE_BYTES FRAME_MAX_BYTES
#define TERMINAL_CHUNK_BYTES 65536
#define DRAIN_BYTES_MAX FRAME_MAX_BYTES
#define EXIT_PAYLOAD_BYTES 8
#define EXIT_FRAME_BYTES (FRAME_HEADER_BYTES + EXIT_PAYLOAD_BYTES)
#define TERMINAL_FRAME_BYTES (FRAME_HEADER_BYTES + TERMINAL_CHUNK_BYTES)
#define OUTPUT_QUEUE_BYTES (4 * TERMINAL_FRAME_BYTES + EXIT_FRAME_BYTES)
#define RESIZE_PAYLOAD_BYTES 4
#define DIMENSION_MAX 65535
#define DESCRIPTOR_CLOSE_MAX 65536
#define KILL_GRACE_MS 1000
#define GROUP_POLL_MS 10
#define NO_STATUS (-1)

#define CONTROL_DESCRIPTOR 3
#define FRAME_IN_DATA 1
#define FRAME_IN_RESIZE 2
#define FRAME_IN_HANGUP 3
#define FRAME_OUT_DATA 1
#define FRAME_OUT_EXIT 2

static int wake_pipe[2] = {-1, -1};
static volatile sig_atomic_t stop_signalled = 0;

static unsigned char input_queue[INPUT_QUEUE_BYTES];
static size_t input_queue_head = 0;
static size_t input_queue_length = 0;

static unsigned char output_queue[OUTPUT_QUEUE_BYTES];
static size_t output_head = 0;
static size_t output_length = 0;
static unsigned char discarded_output[TERMINAL_CHUNK_BYTES];

static int terminal_master = -1;
static pid_t child_process = -1;
static int child_reaped = 0;
static int child_wait_status = 0;
static int child_status_known = 0;
static int terminal_open = 1;
static int output_open = 1;
static int stopping = 0;
static int group_killed = 0;
static int abandoned = 0;
static int terminal_drained = 0;
static size_t drained_bytes = 0;
static int final_queued = 0;
static int exit_status = 0;
static long stop_deadline_ms = 0;

struct frame_reader {
  int descriptor;
  int open;
  int carries_data;
  unsigned char header[FRAME_HEADER_BYTES];
  size_t header_have;
  int payload_expected;
  int type;
  size_t payload_remaining;
  unsigned char control[RESIZE_PAYLOAD_BYTES];
  size_t control_have;
};

static struct frame_reader data_reader = {.descriptor = STDIN_FILENO, .open = 1, .carries_data = 1};
static struct frame_reader control_reader = {.descriptor = CONTROL_DESCRIPTOR, .open = 1, .carries_data = 0};

static void say(const char *what) {
  dprintf(STDERR_FILENO, "%s: %s\n", PROGRAM_NAME, what);
}

static void complain(const char *what) {
  dprintf(STDERR_FILENO, "%s: %s: %s\n", PROGRAM_NAME, what, strerror(errno));
}

static int usage(void) {
  say("usage: <cols> <rows> <file> [argument]...");
  return EXIT_USAGE;
}

static long monotonic_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (long)now.tv_sec * 1000L + (long)(now.tv_nsec / 1000000L);
}

static void wake_main_loop(int number) {
  int saved = errno;
  if (number == SIGTERM || number == SIGHUP) stop_signalled = 1;
  char byte = 1;
  ssize_t written = write(wake_pipe[1], &byte, 1);
  (void)written;
  errno = saved;
}

static int parse_dimension(const char *text, unsigned short *dimension) {
  char *end = NULL;
  errno = 0;
  long value = strtol(text, &end, 10);
  if (errno != 0 || end == text || *end != '\0' || value < 1 || value > DIMENSION_MAX) return -1;
  *dimension = (unsigned short)value;
  return 0;
}

static int make_descriptor_private_and_nonblocking(int descriptor, int nonblocking) {
  int descriptor_flags = fcntl(descriptor, F_GETFD);
  if (descriptor_flags < 0 || fcntl(descriptor, F_SETFD, descriptor_flags | FD_CLOEXEC) != 0) return -1;
  if (!nonblocking) return 0;
  int status_flags = fcntl(descriptor, F_GETFL);
  return status_flags < 0 || fcntl(descriptor, F_SETFL, status_flags | O_NONBLOCK) != 0 ? -1 : 0;
}

static void run_child(int slave, int session_ready, char **command) {
  sigset_t nothing_blocked;
  sigemptyset(&nothing_blocked);
  for (int number = 1; number < NSIG; number += 1) {
    if (number != SIGKILL && number != SIGSTOP) signal(number, SIG_DFL);
  }
  sigprocmask(SIG_SETMASK, &nothing_blocked, NULL);
  if (setsid() < 0) {
    dprintf(slave, "%s: the session could not be started: %s\n", PROGRAM_NAME, strerror(errno));
    _exit(EXIT_NOT_STARTED);
  }
  if (ioctl(slave, TIOCSCTTY, 0) != 0) {
    dprintf(slave, "%s: the terminal could not become the controlling terminal: %s\n", PROGRAM_NAME, strerror(errno));
    _exit(EXIT_NOT_STARTED);
  }
  close(session_ready);
  int terminal = slave;
  if (terminal <= STDERR_FILENO) terminal = fcntl(slave, F_DUPFD, STDERR_FILENO + 1);
  if (terminal < 0 || dup2(terminal, STDIN_FILENO) < 0 || dup2(terminal, STDOUT_FILENO) < 0 || dup2(terminal, STDERR_FILENO) < 0) _exit(EXIT_NOT_STARTED);
  long open_limit = sysconf(_SC_OPEN_MAX);
  if (open_limit < 0 || open_limit > DESCRIPTOR_CLOSE_MAX) open_limit = DESCRIPTOR_CLOSE_MAX;
  for (int descriptor = STDERR_FILENO + 1; descriptor < open_limit; descriptor += 1) close(descriptor);
  execvp(command[0], command);
  dprintf(STDERR_FILENO, "%s: %s: %s\n", PROGRAM_NAME, command[0], strerror(errno));
  _exit(EXIT_COMMAND_NOT_FOUND);
}

static void hangup_group(void) {
  kill(-child_process, SIGHUP);
}

static void kill_group(void) {
  kill(-child_process, SIGKILL);
}

static int group_present(void) {
  return kill(-child_process, 0) == 0 || errno == EPERM;
}

static void start_stopping(int status_to_exit_with, int keep_output) {
  if (stopping || child_reaped) return;
  stopping = 1;
  exit_status = status_to_exit_with;
  if (!keep_output) output_open = 0;
  hangup_group();
  stop_deadline_ms = monotonic_ms() + KILL_GRACE_MS;
}

static void drop_output(void) {
  output_open = 0;
  output_length = 0;
  output_head = 0;
}

static int output_has_room(size_t needed) {
  return output_length + needed <= OUTPUT_QUEUE_BYTES;
}

static unsigned char *output_tail_for(size_t needed) {
  if (output_head > 0 && output_head + output_length + needed > OUTPUT_QUEUE_BYTES) {
    memmove(output_queue, output_queue + output_head, output_length);
    output_head = 0;
  }
  return output_queue + output_head + output_length;
}

static void write_frame_header(unsigned char *at, unsigned char type, size_t length) {
  at[0] = type;
  at[1] = (unsigned char)(length >> 24);
  at[2] = (unsigned char)(length >> 16);
  at[3] = (unsigned char)(length >> 8);
  at[4] = (unsigned char)length;
}

static void flush_output(void) {
  if (!output_open || output_length == 0) return;
  ssize_t wrote = write(STDOUT_FILENO, output_queue + output_head, output_length);
  if (wrote > 0) {
    output_head += (size_t)wrote;
    output_length -= (size_t)wrote;
    if (output_length == 0) output_head = 0;
    return;
  }
  if (wrote < 0 && (errno == EAGAIN || errno == EINTR)) return;
  drop_output();
  start_stopping(0, 0);
}

static int can_read_terminal(void) {
  return terminal_open && (!output_open || output_has_room(TERMINAL_FRAME_BYTES + EXIT_FRAME_BYTES));
}

static void close_terminal(void) {
  terminal_open = 0;
  input_queue_length = 0;
  input_queue_head = 0;
}

enum terminal_read { TERMINAL_READ_DATA, TERMINAL_READ_WOULD_BLOCK, TERMINAL_READ_NO_ROOM, TERMINAL_READ_CLOSED };

static enum terminal_read read_terminal(size_t *bytes_read) {
  *bytes_read = 0;
  if (!terminal_open) return TERMINAL_READ_CLOSED;
  if (!can_read_terminal()) return TERMINAL_READ_NO_ROOM;
  unsigned char *frame = output_open ? output_tail_for(TERMINAL_FRAME_BYTES) : discarded_output;
  unsigned char *payload = output_open ? frame + FRAME_HEADER_BYTES : discarded_output;
  ssize_t got;
  do {
    got = read(terminal_master, payload, TERMINAL_CHUNK_BYTES);
  } while (got < 0 && errno == EINTR);
  if (got > 0) {
    *bytes_read = (size_t)got;
    if (output_open) {
      write_frame_header(frame, FRAME_OUT_DATA, (size_t)got);
      output_length += FRAME_HEADER_BYTES + (size_t)got;
    }
    return TERMINAL_READ_DATA;
  }
  if (got < 0 && errno == EAGAIN) return TERMINAL_READ_WOULD_BLOCK;
  close_terminal();
  return TERMINAL_READ_CLOSED;
}

static void drain_terminal(void) {
  while (!terminal_drained) {
    size_t got = 0;
    enum terminal_read result = read_terminal(&got);
    if (result == TERMINAL_READ_NO_ROOM) return;
    if (result != TERMINAL_READ_DATA) {
      terminal_drained = 1;
      return;
    }
    drained_bytes += got;
    if (drained_bytes >= DRAIN_BYTES_MAX) terminal_drained = 1;
  }
}

static void flush_input_queue(void) {
  if (input_queue_length == 0 || !terminal_open) return;
  ssize_t wrote = write(terminal_master, input_queue + input_queue_head, input_queue_length);
  if (wrote > 0) {
    input_queue_head += (size_t)wrote;
    input_queue_length -= (size_t)wrote;
    if (input_queue_length == 0) input_queue_head = 0;
    return;
  }
  if (wrote < 0 && (errno == EAGAIN || errno == EINTR)) return;
  close_terminal();
}

static void apply_resize(const struct frame_reader *reader) {
  struct winsize size;
  memset(&size, 0, sizeof size);
  size.ws_col = (unsigned short)((reader->control[0] << 8) | reader->control[1]);
  size.ws_row = (unsigned short)((reader->control[2] << 8) | reader->control[3]);
  ioctl(terminal_master, TIOCSWINSZ, &size);
}

static void end_for_protocol_violation(void) {
  start_stopping(EXIT_PROTOCOL, 0);
}

static void finish_header(struct frame_reader *reader) {
  size_t length = ((size_t)reader->header[1] << 24) | ((size_t)reader->header[2] << 16) | ((size_t)reader->header[3] << 8) | (size_t)reader->header[4];
  reader->type = reader->header[0];
  reader->header_have = 0;
  if (length > FRAME_MAX_BYTES) {
    end_for_protocol_violation();
    return;
  }
  if (reader->carries_data) {
    if (reader->type != FRAME_IN_DATA) {
      end_for_protocol_violation();
      return;
    }
    reader->payload_remaining = length;
    reader->payload_expected = length > 0;
    return;
  }
  if (reader->type == FRAME_IN_HANGUP && length == 0) {
    start_stopping(0, 1);
    return;
  }
  if (reader->type == FRAME_IN_RESIZE && length == RESIZE_PAYLOAD_BYTES) {
    reader->payload_remaining = length;
    reader->payload_expected = 1;
    reader->control_have = 0;
    return;
  }
  end_for_protocol_violation();
}

static ssize_t read_data_payload(struct frame_reader *reader) {
  if (!terminal_open) {
    size_t want = reader->payload_remaining < TERMINAL_CHUNK_BYTES ? reader->payload_remaining : TERMINAL_CHUNK_BYTES;
    return read(reader->descriptor, discarded_output, want);
  }
  if (input_queue_head > 0 && input_queue_head + input_queue_length == INPUT_QUEUE_BYTES) {
    memmove(input_queue, input_queue + input_queue_head, input_queue_length);
    input_queue_head = 0;
  }
  size_t room = INPUT_QUEUE_BYTES - input_queue_head - input_queue_length;
  size_t want = reader->payload_remaining < room ? reader->payload_remaining : room;
  if (want > TERMINAL_CHUNK_BYTES) want = TERMINAL_CHUNK_BYTES;
  ssize_t got = read(reader->descriptor, input_queue + input_queue_head + input_queue_length, want);
  if (got > 0) input_queue_length += (size_t)got;
  return got;
}

static void read_input(struct frame_reader *reader) {
  ssize_t got;
  if (!reader->payload_expected) {
    got = read(reader->descriptor, reader->header + reader->header_have, FRAME_HEADER_BYTES - reader->header_have);
  } else if (!reader->carries_data) {
    got = read(reader->descriptor, reader->control + reader->control_have, reader->payload_remaining);
  } else {
    got = read_data_payload(reader);
  }
  if (got < 0 && (errno == EAGAIN || errno == EINTR)) return;
  if (got <= 0) {
    reader->open = 0;
    start_stopping(0, 0);
    return;
  }
  if (!reader->payload_expected) {
    reader->header_have += (size_t)got;
    if (reader->header_have == FRAME_HEADER_BYTES) finish_header(reader);
    return;
  }
  reader->payload_remaining -= (size_t)got;
  if (reader->payload_remaining == 0) reader->payload_expected = 0;
  if (!reader->carries_data) {
    reader->control_have += (size_t)got;
    if (reader->payload_remaining == 0) apply_resize(reader);
  }
}

static void reap_child(void) {
  if (child_reaped) return;
  int status = 0;
  pid_t waited = waitpid(child_process, &status, WNOHANG);
  if (waited == child_process) {
    child_reaped = 1;
    child_status_known = 1;
    child_wait_status = status;
  } else if (waited < 0 && errno == ECHILD) {
    child_reaped = 1;
  }
}

static void queue_exit_frame(void) {
  final_queued = 1;
  if (!output_open) return;
  int code = NO_STATUS;
  int signal_number = NO_STATUS;
  if (child_status_known && WIFEXITED(child_wait_status)) code = WEXITSTATUS(child_wait_status);
  else if (child_status_known && WIFSIGNALED(child_wait_status)) signal_number = WTERMSIG(child_wait_status);
  else signal_number = SIGKILL;
  uint32_t code_bits = (uint32_t)code;
  uint32_t signal_bits = (uint32_t)signal_number;
  unsigned char *frame = output_tail_for(EXIT_FRAME_BYTES);
  write_frame_header(frame, FRAME_OUT_EXIT, EXIT_PAYLOAD_BYTES);
  for (int index = 0; index < 4; index += 1) {
    frame[FRAME_HEADER_BYTES + index] = (unsigned char)(code_bits >> (24 - 8 * index));
    frame[FRAME_HEADER_BYTES + 4 + index] = (unsigned char)(signal_bits >> (24 - 8 * index));
  }
  output_length += EXIT_FRAME_BYTES;
}

static void clear_wake_pipe(void) {
  char scratch[64];
  while (read(wake_pipe[0], scratch, sizeof scratch) > 0) {
  }
}

static void enforce_stop_deadline(void) {
  if (!stopping || abandoned || monotonic_ms() < stop_deadline_ms) return;
  if (!group_killed && (!child_reaped || group_present())) {
    kill_group();
    group_killed = 1;
    stop_deadline_ms = monotonic_ms() + KILL_GRACE_MS;
    return;
  }
  drop_output();
  abandoned = 1;
}

static int child_is_over(void) {
  return abandoned || (child_reaped && (!stopping || !group_present()));
}

static int poll_timeout_ms(void) {
  if (!stopping || abandoned) return -1;
  long remaining = stop_deadline_ms - monotonic_ms();
  if (remaining < 0) remaining = 0;
  if (child_reaped && remaining > GROUP_POLL_MS) remaining = GROUP_POLL_MS;
  return (int)remaining;
}

static void serve(void) {
  for (;;) {
    reap_child();
    if (stop_signalled) start_stopping(0, 0);
    enforce_stop_deadline();
    int over = child_is_over();
    if (over && !final_queued) {
      if (!abandoned) drain_terminal();
      if (terminal_drained || abandoned) queue_exit_frame();
    }
    if (final_queued && (output_length == 0 || !output_open)) return;
    struct pollfd watched[5];
    short terminal_events = (short)((!over && can_read_terminal() ? POLLIN : 0) | (!over && input_queue_length > 0 ? POLLOUT : 0));
    int data_wanted = !over && data_reader.open && (input_queue_length < INPUT_QUEUE_BYTES || !terminal_open);
    watched[0].fd = wake_pipe[0];
    watched[0].events = POLLIN;
    watched[1].fd = terminal_open && terminal_events != 0 ? terminal_master : -1;
    watched[1].events = terminal_events;
    watched[2].fd = data_wanted ? data_reader.descriptor : -1;
    watched[2].events = POLLIN;
    watched[3].fd = output_open && output_length > 0 ? STDOUT_FILENO : -1;
    watched[3].events = POLLOUT;
    watched[4].fd = control_reader.open ? control_reader.descriptor : -1;
    watched[4].events = POLLIN;
    for (int index = 0; index < 5; index += 1) watched[index].revents = 0;
    if (poll(watched, 5, poll_timeout_ms()) < 0) continue;
    if (watched[0].revents != 0) clear_wake_pipe();
    if (watched[1].revents & POLLOUT) flush_input_queue();
    if (watched[1].revents & (POLLIN | POLLHUP | POLLERR)) {
      size_t ignored = 0;
      read_terminal(&ignored);
    }
    if (watched[2].revents & (POLLIN | POLLHUP | POLLERR)) read_input(&data_reader);
    if (watched[4].revents & (POLLIN | POLLHUP | POLLERR)) read_input(&control_reader);
    if (watched[3].revents & (POLLOUT | POLLHUP | POLLERR)) flush_output();
  }
}

static void install_signal_handlers(void) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = wake_main_loop;
  sigemptyset(&action.sa_mask);
  action.sa_flags = SA_NOCLDSTOP;
  sigaction(SIGCHLD, &action, NULL);
  sigaction(SIGTERM, &action, NULL);
  sigaction(SIGHUP, &action, NULL);
  signal(SIGPIPE, SIG_IGN);
}

static void wait_for_session(int session_ready) {
  char byte;
  ssize_t got;
  do {
    got = read(session_ready, &byte, 1);
  } while (got < 0 && errno == EINTR);
  close(session_ready);
}

int main(int argc, char **argv) {
  if (argc < 4) return usage();
  struct winsize size;
  memset(&size, 0, sizeof size);
  if (parse_dimension(argv[1], &size.ws_col) != 0 || parse_dimension(argv[2], &size.ws_row) != 0) return usage();
  if (fcntl(CONTROL_DESCRIPTOR, F_GETFD) < 0 || make_descriptor_private_and_nonblocking(CONTROL_DESCRIPTOR, 1) != 0) {
    say("usage: descriptor 3 must be the pipe that carries control frames");
    return EXIT_USAGE;
  }
  if (pipe(wake_pipe) != 0 || make_descriptor_private_and_nonblocking(wake_pipe[0], 1) != 0 || make_descriptor_private_and_nonblocking(wake_pipe[1], 1) != 0) {
    complain("the wake channel could not be made");
    return EXIT_NOT_STARTED;
  }
  int session_ready[2];
  if (pipe(session_ready) != 0 || make_descriptor_private_and_nonblocking(session_ready[0], 0) != 0 || make_descriptor_private_and_nonblocking(session_ready[1], 0) != 0) {
    complain("the start channel could not be made");
    return EXIT_NOT_STARTED;
  }
  int stdout_flags = fcntl(STDOUT_FILENO, F_GETFL);
  if (stdout_flags < 0 || fcntl(STDOUT_FILENO, F_SETFL, stdout_flags | O_NONBLOCK) != 0) {
    complain("the output could not be made non-blocking");
    return EXIT_NOT_STARTED;
  }
  int slave = -1;
  if (openpty(&terminal_master, &slave, NULL, NULL, &size) != 0) {
    complain("the terminal could not be opened");
    return EXIT_NOT_STARTED;
  }
  if (make_descriptor_private_and_nonblocking(terminal_master, 1) != 0) {
    complain("the terminal could not be set up");
    return EXIT_NOT_STARTED;
  }
  install_signal_handlers();
  sigset_t handled;
  sigset_t before;
  sigemptyset(&handled);
  sigaddset(&handled, SIGCHLD);
  sigaddset(&handled, SIGTERM);
  sigaddset(&handled, SIGHUP);
  sigprocmask(SIG_BLOCK, &handled, &before);
  child_process = fork();
  if (child_process < 0) {
    complain("the program could not be started");
    return EXIT_NOT_STARTED;
  }
  if (child_process == 0) {
    close(session_ready[0]);
    run_child(slave, session_ready[1], argv + 3);
  }
  close(slave);
  close(session_ready[1]);
  sigprocmask(SIG_SETMASK, &before, NULL);
  wait_for_session(session_ready[0]);
  serve();
  return exit_status;
}
