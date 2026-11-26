#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stddef.h>

#define PROBE_FILE_RENAME_INFO_EX 22
#define PROBE_RENAME_FLAG_POSIX_SEMANTICS 0x00000002u

typedef struct {
  DWORD flags;
  HANDLE root;
  DWORD length;
  WCHAR name[1];
} PROBE_RENAME_INFO;

static BOOL same(const WCHAR *left, const WCHAR *right) {
  return lstrcmpW(left, right) == 0;
}

static DWORD rename_classic(const WCHAR *from, const WCHAR *to) {
  return MoveFileExW(from, to, 0) ? ERROR_SUCCESS : GetLastError();
}

static DWORD rename_posix(const WCHAR *from, const WCHAR *to) {
  DWORD length = (DWORD)lstrlenW(to) * sizeof(WCHAR);
  DWORD size = (DWORD)offsetof(PROBE_RENAME_INFO, name) + length + sizeof(WCHAR);
  PROBE_RENAME_INFO *info;
  HANDLE source;
  DWORD error = ERROR_SUCCESS;
  source = CreateFileW(from, DELETE | SYNCHRONIZE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (source == INVALID_HANDLE_VALUE) return GetLastError();
  info = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, size);
  if (info == NULL) {
    CloseHandle(source);
    return ERROR_NOT_ENOUGH_MEMORY;
  }
  info->flags = PROBE_RENAME_FLAG_POSIX_SEMANTICS;
  info->root = NULL;
  info->length = length;
  CopyMemory(info->name, to, length);
  if (!SetFileInformationByHandle(source, (FILE_INFO_BY_HANDLE_CLASS)PROBE_FILE_RENAME_INFO_EX, info, size)) error = GetLastError();
  HeapFree(GetProcessHeap(), 0, info);
  CloseHandle(source);
  return error;
}

int wmain(int argc, WCHAR **argv) {
  if (argc != 4) ExitProcess(ERROR_BAD_ARGUMENTS);
  if (same(argv[1], L"classic")) ExitProcess(rename_classic(argv[2], argv[3]));
  if (same(argv[1], L"posix")) ExitProcess(rename_posix(argv[2], argv[3]));
  ExitProcess(ERROR_BAD_ARGUMENTS);
}
