// Anfitrión mínimo de plugins VISE para LARP y Vodka (sin VISE ni larp_coop).
//
// LARP y Vodka cargan todo .asi de mods\. Este .asi hace de anfitrión de la ABI pública de
// VISE (1.8) solo en lo que necesita el plugin de FPVI: log, tick, teclado y llamadas a
// natives. Busca la imagen del juego 1.0.2.1, localiza cada comando de script por el id que
// escribe su manejador, se sienta en el hilo de scripts desviando GET_GAME_TIMER y
// DOES_ENTITY_EXIST, y desde ahí ejecuta los ticks del plugin.
//
// Técnica adaptada de larp-coop (win/ride.rs, native.rs), que a su vez la tomó de un mod
// GPL-3.0-or-later; este archivo se distribuye bajo la misma licencia.
//
// NUNCA se ha ejecutado en el juego: se compila y se prueba con un juego falso en Wine.
#ifndef NOMINMAX
#  define NOMINMAX
#endif
#include <windows.h>
#include <psapi.h>
#include <tlhelp32.h>

#include <vise.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <string_view>
#include <climits>
#include <unordered_map>
#include <vector>
#ifdef _MSC_VER
#  include <intrin.h>
#else
#  include <x86intrin.h>
#endif

namespace {

// ---- Registro -------------------------------------------------------------------------
std::wstring g_dir;      // carpeta de este .asi
std::mutex g_log_mutex;

void host_log(const char* fmt, ...)
{
    char text[600];
    va_list ap;
    va_start(ap, fmt);
    std::vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    std::lock_guard lock(g_log_mutex);
    OutputDebugStringA(text);
    const std::wstring path = g_dir + L"fpvi_host.log";
    const HANDLE f = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                 nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    char line[700];
    const int n = std::snprintf(line, sizeof line, "%02d:%02d:%02d.%03d %s\r\n", t.wHour, t.wMinute,
                                t.wSecond, t.wMilliseconds, text);
    DWORD w = 0;
    if (n > 0) WriteFile(f, line, static_cast<DWORD>(n), &w, nullptr);
    CloseHandle(f);
}

// ---- Imagen del juego -----------------------------------------------------------------
constexpr std::uint32_t kStamp = 0x6AF783D4;     // TimeDateStamp del PE 1.0.2.1
constexpr std::uint32_t kImageSize = 0x0B06D000; // SizeOfImage
constexpr std::uint32_t kGetGameTimerRva = 0x3e85810;
constexpr std::uint8_t kGetGameTimerHead[5] = {0x56, 0x48, 0x83, 0xec, 0x20};

std::uintptr_t g_base = 0;
std::size_t g_size = 0;

bool read_mem(const void* from, void* to, std::size_t n)
{
    SIZE_T got = 0;
    return ReadProcessMemory(GetCurrentProcess(), from, to, n, &got) && got == n;
}

struct Pe {
    std::uint32_t stamp = 0, size = 0, pdata_rva = 0, pdata_size = 0;
};

bool parse_pe(std::uintptr_t base, Pe& out)
{
    std::uint8_t head[0x400];
    if (!read_mem(reinterpret_cast<void*>(base), head, sizeof head)) return false;
    if (head[0] != 'M' || head[1] != 'Z') return false;
    std::uint32_t e;
    std::memcpy(&e, head + 0x3c, 4);
    if (e + 0x108 > sizeof head || std::memcmp(head + e, "PE\0\0", 4) != 0) return false;
    const std::uint8_t* coff = head + e + 4;
    std::memcpy(&out.stamp, coff + 4, 4);
    const std::uint8_t* opt = coff + 20;
    std::uint16_t magic;
    std::memcpy(&magic, opt, 2);
    if (magic != 0x20b) return false;
    std::memcpy(&out.size, opt + 56, 4);
    std::memcpy(&out.pdata_rva, opt + 112 + 3 * 8, 4);
    std::memcpy(&out.pdata_size, opt + 112 + 3 * 8 + 4, 4);
    return true;
}

bool is_title(std::uintptr_t base, Pe& pe)
{
#ifdef FPVI_TEST
    return parse_pe(base, pe);
#else
    return parse_pe(base, pe) && pe.stamp == kStamp && pe.size == kImageSize;
#endif
}

Pe g_pe;

bool is_readable_protect(DWORD protect) noexcept
{
    if (protect & (PAGE_GUARD | PAGE_NOACCESS)) return false;
    const DWORD prot = protect & 0xFFu;
    return prot == PAGE_READONLY || prot == PAGE_READWRITE || prot == PAGE_WRITECOPY ||
           prot == PAGE_EXECUTE_READ || prot == PAGE_EXECUTE_READWRITE ||
           prot == PAGE_EXECUTE_WRITECOPY;
}

bool is_exec_protect(DWORD protect) noexcept
{
    if (protect & (PAGE_GUARD | PAGE_NOACCESS)) return false;
    const DWORD prot = protect & 0xFFu;
    return prot == PAGE_EXECUTE || prot == PAGE_EXECUTE_READ ||
           prot == PAGE_EXECUTE_READWRITE || prot == PAGE_EXECUTE_WRITECOPY;
}

bool is_range_committed_readable(std::uintptr_t start, std::size_t len) noexcept
{
    if (len == 0 || start > UINTPTR_MAX - len) return false;
    std::uintptr_t cur = start;
    const std::uintptr_t end = start + len;
    while (cur < end) {
        MEMORY_BASIC_INFORMATION mbi{};
        if (!VirtualQuery(reinterpret_cast<void*>(cur), &mbi, sizeof mbi) || mbi.RegionSize == 0)
            return false;
        if (mbi.State != MEM_COMMIT || !is_readable_protect(mbi.Protect))
            return false;
        const std::uintptr_t reg_end = reinterpret_cast<std::uintptr_t>(mbi.BaseAddress) + mbi.RegionSize;
        if (reg_end <= cur) return false;
        cur = reg_end;
    }
    return true;
}

// Strict validation for non-MEM_IMAGE (manual-map) fallbacks so raw PE file buffers
// in heap/cache memory are never mistaken for the mapped game image.
bool is_mapped_title_fallback(std::uintptr_t base, const Pe& pe)
{
    if (pe.pdata_rva == 0 || pe.pdata_size < 12) return false;
    if (static_cast<std::uint64_t>(pe.pdata_rva) + pe.pdata_size > pe.size) return false;
    if (static_cast<std::uint64_t>(kGetGameTimerRva) + sizeof(kGetGameTimerHead) > pe.size) return false;
    if (!is_range_committed_readable(base + pe.pdata_rva, pe.pdata_size)) return false;
    MEMORY_BASIC_INFORMATION ride_mbi{};
    const auto ride_addr = base + kGetGameTimerRva;
    if (!VirtualQuery(reinterpret_cast<void*>(ride_addr), &ride_mbi, sizeof ride_mbi) ||
        ride_mbi.RegionSize == 0 || ride_mbi.State != MEM_COMMIT || !is_exec_protect(ride_mbi.Protect)) {
        return false;
    }
    std::uint8_t head[sizeof(kGetGameTimerHead)]{};
    if (!read_mem(reinterpret_cast<void*>(ride_addr), head, sizeof head)) return false;
    return std::memcmp(head, kGetGameTimerHead, sizeof kGetGameTimerHead) == 0;
}

bool find_title()
{
#ifdef FPVI_TEST // el «juego» es el ejecutable de la prueba
    {
        Pe pe;
        const auto base = reinterpret_cast<std::uintptr_t>(GetModuleHandleW(nullptr));
        if (!is_title(base, pe)) return false;
        g_base = base;
        g_size = pe.size;
        g_pe = pe;
        return true;
    }
#endif
    HMODULE mods[2048];
    DWORD need = 0;
    if (EnumProcessModules(GetCurrentProcess(), mods, sizeof mods, &need)) {
        const std::size_t n = std::min<std::size_t>(need / sizeof(HMODULE), 2048);
        for (std::size_t i = 0; i < n; ++i) {
            MODULEINFO mi{};
            if (!GetModuleInformation(GetCurrentProcess(), mods[i], &mi, sizeof mi)) continue;
            Pe pe;
            if (mi.SizeOfImage >= kGetGameTimerRva + 0x400 && is_title(reinterpret_cast<std::uintptr_t>(mods[i]), pe)) {
                g_base = reinterpret_cast<std::uintptr_t>(mods[i]);
                g_size = pe.size;
                g_pe = pe;
                return true;
            }
        }
    }
    // Imágenes que no salen en la lista de módulos.
    SYSTEM_INFO si;
    GetSystemInfo(&si);
    const auto min_addr = reinterpret_cast<std::uintptr_t>(si.lpMinimumApplicationAddress);
    const auto max_addr = reinterpret_cast<std::uintptr_t>(si.lpMaximumApplicationAddress);

    // Pasada 1: imagen PE real (MEM_IMAGE) mapeada en AllocationBase.
    auto at = min_addr;
    for (int q = 0; at < max_addr && q < 400000; ++q) {
        MEMORY_BASIC_INFORMATION r{};
        if (!VirtualQuery(reinterpret_cast<void*>(at), &r, sizeof r) || r.RegionSize == 0) break;
        const auto start = reinterpret_cast<std::uintptr_t>(r.BaseAddress);
        Pe pe;
        if (r.State == MEM_COMMIT && r.Type == MEM_IMAGE &&
            reinterpret_cast<std::uintptr_t>(r.AllocationBase) == start && is_title(start, pe)) {
            g_base = start;
            g_size = pe.size;
            g_pe = pe;
            return true;
        }
        const auto next = start + r.RegionSize;
        if (next <= at) break;
        at = next;
    }

    // Pasada 2: fallback estricto para cargadores manual-map (no MEM_IMAGE).
    // Exige AllocationBase == start, .pdata legible y GET_GAME_TIMER ejecutable con prologo esperado.
    at = min_addr;
    for (int q = 0; at < max_addr && q < 400000; ++q) {
        MEMORY_BASIC_INFORMATION r{};
        if (!VirtualQuery(reinterpret_cast<void*>(at), &r, sizeof r) || r.RegionSize == 0) break;
        const auto start = reinterpret_cast<std::uintptr_t>(r.BaseAddress);
        Pe pe;
        if (r.State == MEM_COMMIT && r.Type != MEM_IMAGE &&
            reinterpret_cast<std::uintptr_t>(r.AllocationBase) == start &&
            r.RegionSize >= 0x400 && is_readable_protect(r.Protect) &&
            is_title(start, pe) && is_mapped_title_fallback(start, pe)) {
            g_base = start;
            g_size = pe.size;
            g_pe = pe;
            return true;
        }
        const auto next = start + r.RegionSize;
        if (next <= at) break;
        at = next;
    }
    return false;
}

// ---- Comandos de script ---------------------------------------------------------------
// Un manejador empieza por «cmp dword [rcx+10h],0 ; js» y, en la rama de cuenta negativa,
// escribe su propio id de 64 bits: «mov rcx, imm64 ; mov [rax], rcx».
std::uint64_t handler_id(const std::uint8_t* c, std::size_t n)
{
    static const std::uint8_t cmp[4] = {0x83, 0x79, 0x10, 0x00};
    const std::size_t headn = std::min<std::size_t>(n, 0x28);
    std::size_t at = SIZE_MAX;
    for (std::size_t i = 0; i + 4 <= headn; ++i)
        if (std::memcmp(c + i, cmp, 4) == 0) { at = i + 4; break; }
    if (at == SIZE_MAX) return 0;
    if (at + 1 < n && (c[at] == 0x48 || c[at] == 0x49 || c[at] == 0x4c) && c[at + 1] == 0x89) at += 3;
    std::ptrdiff_t target;
    if (at + 1 < n && c[at] == 0x78) {
        target = static_cast<std::ptrdiff_t>(at) + 2 + static_cast<std::int8_t>(c[at + 1]);
    } else if (at + 5 < n && c[at] == 0x0f && c[at + 1] == 0x88) {
        std::int32_t rel;
        std::memcpy(&rel, c + at + 2, 4);
        target = static_cast<std::ptrdiff_t>(at) + 6 + rel;
    } else {
        return 0;
    }
    if (target < 0) return 0;
    const std::size_t end = std::min<std::size_t>(static_cast<std::size_t>(target) + 24, n);
    for (std::size_t j = static_cast<std::size_t>(target); j + 13 <= end; ++j) {
        if (c[j] == 0x48 && c[j + 1] == 0xb9 && c[j + 10] == 0x48 && c[j + 11] == 0x89 &&
            c[j + 12] == 0x08) {
            std::uint64_t id;
            std::memcpy(&id, c + j + 2, 8);
            return id;
        }
    }
    return 0;
}

// id -> RVA del manejador; 0 si dos funciones lo escriben (ambiguo).
std::unordered_map<std::uint64_t, std::uint32_t> g_handlers;
std::size_t g_scanned = 0;

void scan_handlers()
{
    g_handlers.clear();
    g_scanned = 0;
    if (!g_pe.pdata_rva || g_pe.pdata_size < 12) return;
    const std::size_t count = g_pe.pdata_size / 12;
    std::vector<std::uint8_t> table(g_pe.pdata_size);
    if (!read_mem(reinterpret_cast<void*>(g_base + g_pe.pdata_rva), table.data(), table.size())) return;
    std::uint8_t code[0x100];
    for (std::size_t i = 0; i < count; ++i) {
        std::uint32_t begin, end;
        std::memcpy(&begin, table.data() + i * 12, 4);
        std::memcpy(&end, table.data() + i * 12 + 4, 4);
        if (end <= begin || begin >= g_size) continue;
        ++g_scanned;
        if (!read_mem(reinterpret_cast<void*>(g_base + begin), code, sizeof code)) continue;
        const std::uint64_t id = handler_id(code, sizeof code);
        if (!id) continue;
        const auto it = g_handlers.find(id);
        if (it == g_handlers.end()) g_handlers.emplace(id, begin);
        else if (it->second != begin) it->second = 0;
    }
}

struct Context {
    std::uint64_t* args;
    std::uint64_t* results;
    std::int32_t args_len;
    std::int32_t results_len;
};
using Handler = void(__stdcall*)(Context*);

// ---- Hilo de scripts ------------------------------------------------------------------
struct Ride {
    std::uint64_t id;
    std::uint32_t rva;
    std::vector<std::uint8_t> head; // primeras instrucciones enteras, sin RIP relativo
};
const Ride kRides[2] = {
    {0x582c0998b0981713ull, kGetGameTimerRva,
     {kGetGameTimerHead, kGetGameTimerHead + sizeof(kGetGameTimerHead)}},       // GET_GAME_TIMER
    {0xd1f0e9882bd42914ull, 0x3c07510, {0x56, 0x57, 0x48, 0x83, 0xec, 0x38}},       // DOES_ENTITY_EXIST
};
constexpr std::size_t kFirst = 8;
constexpr std::uint64_t kPaceUs = 10000;

std::atomic<std::uintptr_t> g_originals[2];
std::atomic<bool> g_busy{false};
std::atomic<std::uint64_t> g_last_tick_tsc{0};
std::atomic<std::uint64_t> g_last_game_ms{UINT64_MAX};
std::atomic<std::uint64_t> g_ride0_last_tsc{0};
std::uint64_t g_tsc_per_1ms = 3'000'000ULL;
std::uint64_t g_tsc_per_10ms = 30'000'000ULL;
std::uint64_t g_tsc_per_50ms = 150'000'000ULL;
std::atomic<bool> g_ready{false};      // el plugin ya se inicializó
std::atomic<std::uint64_t> g_ticks{0};
thread_local int t_in_tick = 0;
std::chrono::steady_clock::time_point g_t0 = std::chrono::steady_clock::now();
std::uint64_t g_last_tick_us = 0;

void calibrate_tsc()
{
    LARGE_INTEGER freq{}, c0{}, c1{};
    if (!QueryPerformanceFrequency(&freq) || freq.QuadPart <= 0) return;
    QueryPerformanceCounter(&c0);
    const std::uint64_t t0 = __rdtsc();
    Sleep(15);
    const std::uint64_t t1 = __rdtsc();
    QueryPerformanceCounter(&c1);
    const double dt_s = static_cast<double>(c1.QuadPart - c0.QuadPart) / static_cast<double>(freq.QuadPart);
    if (dt_s > 0.001 && t1 > t0) {
        const double ticks_per_sec = static_cast<double>(t1 - t0) / dt_s;
        g_tsc_per_1ms = std::max<std::uint64_t>(1, static_cast<std::uint64_t>(ticks_per_sec * 0.001));
        g_tsc_per_10ms = std::max<std::uint64_t>(1, static_cast<std::uint64_t>(ticks_per_sec * 0.01));
        g_tsc_per_50ms = std::max<std::uint64_t>(1, static_cast<std::uint64_t>(ticks_per_sec * 0.05));
    }
}

std::uint64_t now_us()
{
    return static_cast<std::uint64_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - g_t0).count());
}

struct TickCb { std::uint32_t id; vise_tick_fn fn; void* user; };
struct KeyCb { std::uint32_t id; vise_key_fn fn; void* user; };
std::mutex g_cb_mutex;
std::vector<TickCb> g_ticks_cb;
std::vector<KeyCb> g_keys_cb;
std::uint32_t g_next_handle = 1;

vise_plugin_shutdown_fn g_shutdown = nullptr;
// While *g_wants_script is not 0 the plugin must see every script, not only the one that ticks it.
int* g_wants_script = nullptr;
void(__cdecl* g_on_script)() = nullptr;
const vise_host_api_v1* g_api = nullptr;
std::atomic<bool> g_dead{false};

void stop_for_good(const char* why)
{
    host_log("anfitrion: se detiene para siempre: %s", why);
    g_dead.store(true, std::memory_order_release);
    if (g_shutdown) {
        auto fn = g_shutdown;
        g_shutdown = nullptr;
        ++t_in_tick;
        try { fn(g_api); } catch (...) {}
        --t_in_tick;
    }
}

void run_ticks()
{
    const std::uint64_t t = now_us();
    double dt = g_last_tick_us ? (t - g_last_tick_us) / 1e6 : 0.01;
    g_last_tick_us = t;
    if (dt > 1) dt = 1;
    std::vector<TickCb> copy;
    {
        std::lock_guard lock(g_cb_mutex);
        copy = g_ticks_cb;
    }
    ++t_in_tick;
    try {
        for (const auto& cb : copy) cb.fn(cb.user, dt);
    } catch (...) {
        --t_in_tick;
        return stop_for_good("excepcion en un tick");
    }
    --t_in_tick;
}

bool script_wanted()
{
    return g_ready.load(std::memory_order_acquire) && g_wants_script && g_on_script &&
           std::atomic_ref(*g_wants_script).load(std::memory_order_acquire) != 0;
}

// Called with g_busy taken, so never during a tick.
void show_script()
{
    if (!script_wanted()) return;
    ++t_in_tick;
    try {
        g_on_script();
    } catch (...) {
        --t_in_tick;
        return stop_for_good("excepcion en un script observado");
    }
    --t_in_tick;
}

void ride(int which, Context* ctx)
{
    reinterpret_cast<Handler>(g_originals[which].load(std::memory_order_relaxed))(ctx);
    if (g_dead.load(std::memory_order_acquire)) return;
    const std::uint64_t tsc = __rdtsc();
    bool new_game_frame = false;
    std::uint64_t game_ms = 0;
    bool allow_tick = true;
    if (which == 0) {
        g_ride0_last_tsc.store(tsc, std::memory_order_relaxed);
        if (ctx && ctx->results && ctx->results_len >= 1) {
            game_ms = ctx->results[0];
            new_game_frame = (game_ms != g_last_game_ms.load(std::memory_order_relaxed));
        }
    } else {
        const std::uint64_t r0 = g_ride0_last_tsc.load(std::memory_order_relaxed);
        if (r0 != 0 && (tsc - r0) < g_tsc_per_50ms) allow_tick = false;
    }
    if (allow_tick) {
        const std::uint64_t last_tsc = g_last_tick_tsc.load(std::memory_order_relaxed);
        const std::uint64_t elapsed = (last_tsc == 0) ? g_tsc_per_10ms : (tsc - last_tsc);
        const bool due = (new_game_frame && elapsed >= g_tsc_per_1ms) || (elapsed >= g_tsc_per_10ms);
        if (due && g_ready.load(std::memory_order_acquire) &&
            !g_busy.exchange(true, std::memory_order_acquire)) {
            const std::uint64_t check_last = g_last_tick_tsc.load(std::memory_order_relaxed);
            const std::uint64_t check_elapsed = (check_last == 0) ? g_tsc_per_10ms : (tsc - check_last);
            const bool check_new = (which == 0 && ctx && ctx->results && ctx->results_len >= 1 &&
                                    game_ms != g_last_game_ms.load(std::memory_order_relaxed));
            if ((check_new && check_elapsed >= g_tsc_per_1ms) || (check_elapsed >= g_tsc_per_10ms)) {
                if (which == 0 && ctx && ctx->results && ctx->results_len >= 1) {
                    g_last_game_ms.store(game_ms, std::memory_order_relaxed);
                }
                g_last_tick_tsc.store(tsc, std::memory_order_relaxed);
                g_ticks.fetch_add(1, std::memory_order_relaxed);
                run_ticks();
            }
            g_busy.store(false, std::memory_order_release);
            if (g_dead.load(std::memory_order_acquire)) return;
        }
    }
    if (script_wanted() && !g_busy.exchange(true, std::memory_order_acquire)) {
        show_script();
        g_busy.store(false, std::memory_order_release);
    }
}

void __stdcall ride_0(Context* c) { ride(0, c); }
void __stdcall ride_1(Context* c) { ride(1, c); }

// Página escribible a menos de 2 GiB de cualquier punto de la imagen, para saltos rel32.
std::uint8_t* near_page(std::uintptr_t base, std::size_t size)
{
    constexpr std::size_t granule = 0x10000;
    constexpr std::uintptr_t max_reach = 0x7FFF0000ULL;
    if (size >= (1u << 30)) return nullptr;
    const std::uintptr_t img_end = base + size;
    const std::uintptr_t min_addr = (img_end > max_reach) ? ((img_end - max_reach + granule - 1) / granule * granule) : granule;
    const std::uintptr_t max_addr = (base <= UINTPTR_MAX - max_reach) ? ((base + max_reach) / granule * granule) : (UINTPTR_MAX / granule * granule);

    // Search upward from image end using VirtualQuery to skip multi-GB reservations quickly.
    for (std::uintptr_t cur = (img_end + granule - 1) / granule * granule; cur <= max_addr;) {
        MEMORY_BASIC_INFORMATION mbi{};
        if (!VirtualQuery(reinterpret_cast<void*>(cur), &mbi, sizeof mbi) || mbi.RegionSize == 0) break;
        if (mbi.State == MEM_FREE) {
            const std::uintptr_t aligned = ( std::max<std::uintptr_t>(cur, reinterpret_cast<std::uintptr_t>(mbi.BaseAddress)) + granule - 1 ) / granule * granule;
            const std::uintptr_t reg_end = reinterpret_cast<std::uintptr_t>(mbi.BaseAddress) + mbi.RegionSize;
            if (aligned + 4096 <= reg_end && aligned <= max_addr) {
                void* p = VirtualAlloc(reinterpret_cast<void*>(aligned), 4096, MEM_COMMIT | MEM_RESERVE,
                                       PAGE_EXECUTE_READWRITE);
                if (p) return static_cast<std::uint8_t*>(p);
            }
        }
        const std::uintptr_t next = reinterpret_cast<std::uintptr_t>(mbi.BaseAddress) + mbi.RegionSize;
        if (next <= cur) break;
        cur = (next + granule - 1) / granule * granule;
    }

    // Search downward from image base.
    std::uintptr_t hi = (base / granule) * granule;
    while (hi >= min_addr + granule) {
        const std::uintptr_t probe = hi - granule;
        MEMORY_BASIC_INFORMATION mbi{};
        if (!VirtualQuery(reinterpret_cast<void*>(probe), &mbi, sizeof mbi) || mbi.RegionSize == 0) break;
        if (mbi.State == MEM_FREE && probe >= min_addr) {
            void* p = VirtualAlloc(reinterpret_cast<void*>(probe), 4096, MEM_COMMIT | MEM_RESERVE,
                                   PAGE_EXECUTE_READWRITE);
            if (p) return static_cast<std::uint8_t*>(p);
        }
        const std::uintptr_t reg_base = reinterpret_cast<std::uintptr_t>(mbi.BaseAddress);
        hi = (reg_base < probe) ? ((reg_base / granule) * granule) : probe;
    }
    return nullptr;
}

// Ejecuta change() con todos los demás hilos parados y ninguno dentro de [start, start+len).
// change no debe reservar memoria.
template <class F>
bool with_others_stopped(std::uintptr_t start, std::size_t len, F change)
{
    const DWORD me = GetCurrentThreadId(), process = GetCurrentProcessId();
    std::vector<DWORD> ids;
    const HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return false;
    THREADENTRY32 e{};
    e.dwSize = sizeof e;
    for (BOOL more = Thread32First(snap, &e); more; more = Thread32Next(snap, &e))
        if (e.th32OwnerProcessID == process && e.th32ThreadID != me) ids.push_back(e.th32ThreadID);
    CloseHandle(snap);
    auto* ctx = static_cast<CONTEXT*>(_aligned_malloc(sizeof(CONTEXT), 16));
    if (!ctx) return false;
    std::vector<HANDLE> stopped;
    stopped.reserve(ids.size());
    bool done = false;
    for (int attempt = 0; attempt < 200 && !done; ++attempt) {
        bool inside = false;
        for (const DWORD id : ids) {
            const HANDLE th = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT, FALSE, id);
            if (!th) continue;
            if (SuspendThread(th) == static_cast<DWORD>(-1)) { CloseHandle(th); continue; }
            stopped.push_back(th);
            std::memset(ctx, 0, sizeof(CONTEXT));
            ctx->ContextFlags = CONTEXT_CONTROL;
            if (GetThreadContext(th, ctx)) {
                const auto rip = static_cast<std::uintptr_t>(ctx->Rip);
                if (rip >= start && rip < start + len) inside = true;
            }
        }
        if (!inside) { change(); done = true; }
        for (const HANDLE th : stopped) { ResumeThread(th); CloseHandle(th); }
        stopped.clear();
        if (!done) Sleep(1);
    }
    _aligned_free(ctx);
    return done;
}

bool install_ride(int index, std::uint8_t* page)
{
    const Ride& r = kRides[index];
    const auto it = g_handlers.find(r.id);
#ifdef FPVI_TEST
    const std::uint32_t rva = it == g_handlers.end() ? 0 : it->second;
    if (!rva) {
#else
    const std::uint32_t rva = r.rva;
    if (it == g_handlers.end() || it->second != r.rva) {
#endif
        host_log("anfitrion: %s no esta donde se espera; no se usa", index ? "DOES_ENTITY_EXIST" : "GET_GAME_TIMER");
        return false;
    }
    auto* handler = reinterpret_cast<std::uint8_t*>(g_base + rva);
    std::uint8_t now[16];
    if (!read_mem(handler, now, sizeof now) || std::memcmp(now, r.head.data(), r.head.size()) != 0) {
        host_log("anfitrion: los primeros bytes de la ride %d no son los esperados", index);
        return false;
    }
    if (rva % 64 > 64 - kFirst) { host_log("anfitrion: el manejador cruza una linea de cache"); return false; } // los 8 bytes deben estar en una línea de caché

    std::uint8_t* stub = page + index * 64;
    std::uint8_t code[16] = {0x48, 0xb8};
    const std::uintptr_t target = index ? reinterpret_cast<std::uintptr_t>(&ride_1)
                                        : reinterpret_cast<std::uintptr_t>(&ride_0);
    std::memcpy(code + 2, &target, 8);
    code[10] = 0xff;
    code[11] = 0xe0;
    std::memcpy(stub, code, 12);
    std::uint8_t* copy = stub + 16;
    std::memcpy(copy, r.head.data(), r.head.size());
    const std::int64_t back = static_cast<std::int64_t>(reinterpret_cast<std::intptr_t>(handler) + r.head.size()) -
                              static_cast<std::int64_t>(reinterpret_cast<std::intptr_t>(copy) + r.head.size() + 5);
    if (back != static_cast<std::int32_t>(back)) return false;
    copy[r.head.size()] = 0xe9;
    const auto back32 = static_cast<std::int32_t>(back);
    std::memcpy(copy + r.head.size() + 1, &back32, 4);
    FlushInstructionCache(GetCurrentProcess(), stub, 64);
    g_originals[index].store(reinterpret_cast<std::uintptr_t>(copy));

    const std::int64_t rel64 = reinterpret_cast<std::intptr_t>(stub) - (reinterpret_cast<std::intptr_t>(handler) + 5);
    if (rel64 != static_cast<std::int32_t>(rel64)) return false;
    const auto rel = static_cast<std::int32_t>(rel64);
    std::uint8_t first[kFirst];
    std::memcpy(first, handler, kFirst);
    first[0] = 0xe9;
    std::memcpy(first + 1, &rel, 4);
    std::memset(first + 5, 0x90, r.head.size() - 5);
    std::uint64_t word;
    std::memcpy(&word, first, 8);
    DWORD old = 0;
    if (!VirtualProtect(handler, kFirst, PAGE_EXECUTE_READWRITE, &old)) return false;
    const bool ok = with_others_stopped(reinterpret_cast<std::uintptr_t>(handler), kFirst, [&] {
        *reinterpret_cast<volatile std::uint64_t*>(handler) = word; // una sola escritura
    });
    VirtualProtect(handler, kFirst, old, &old);
    FlushInstructionCache(GetCurrentProcess(), handler, kFirst);
    return ok;
}

// ---- Anfitrión VISE -------------------------------------------------------------------
void VISE_CALL h_log(void*, vise_log_level_t level, vise_str_view_t m)
{
    host_log("[plugin %d] %.*s", static_cast<int>(level), static_cast<int>(std::min<std::size_t>(m.len, 400)),
             m.data ? m.data : "");
}

vise_status_t VISE_CALL h_register_tick(void*, vise_tick_fn fn, void* user, vise_handle_t* out)
{
    if (!fn || !out) return VISE_ERR_INVALID_ARG;
    std::lock_guard lock(g_cb_mutex);
    const auto id = g_next_handle++;
    g_ticks_cb.push_back({id, fn, user});
    *out = {id, 1};
    return VISE_OK;
}

vise_status_t VISE_CALL h_unregister_tick(void*, vise_handle_t h)
{
    std::lock_guard lock(g_cb_mutex);
    const auto it = std::find_if(g_ticks_cb.begin(), g_ticks_cb.end(), [&](const TickCb& c) { return c.id == h.id; });
    if (it == g_ticks_cb.end()) return VISE_ERR_NOT_FOUND;
    g_ticks_cb.erase(it);
    return VISE_OK;
}

vise_status_t VISE_CALL h_register_key(void*, vise_key_fn fn, void* user, vise_handle_t* out)
{
    if (!fn || !out) return VISE_ERR_INVALID_ARG;
    std::lock_guard lock(g_cb_mutex);
    const auto id = g_next_handle++;
    g_keys_cb.push_back({id, fn, user});
    *out = {id, 1};
    return VISE_OK;
}

vise_status_t VISE_CALL h_unregister_key(void*, vise_handle_t h)
{
    std::lock_guard lock(g_cb_mutex);
    const auto it = std::find_if(g_keys_cb.begin(), g_keys_cb.end(), [&](const KeyCb& c) { return c.id == h.id; });
    if (it == g_keys_cb.end()) return VISE_ERR_NOT_FOUND;
    g_keys_cb.erase(it);
    return VISE_OK;
}

bool is_wine_host() noexcept
{
    const HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    return ntdll != nullptr && GetProcAddress(ntdll, "wine_get_version") != nullptr;
}

// Enable the layered OSD window by default on native Windows. On Wine (where
// transparent layered windows can tile or turn black under Xwayland), keep it
// opt-in unless FPVI_OSD_WINDOW explicitly overrides it.
bool osd_window_enabled()
{
    wchar_t v[8] = {};
    if (GetEnvironmentVariableW(L"FPVI_OSD_WINDOW", v, 8) > 0 && v[0] != L'\0') {
        return v[0] != L'0';
    }
    return !is_wine_host();
}

vise_status_t VISE_CALL h_query_capability(void*, vise_str_view_t name, std::int32_t* out)
{
    if (!out) return VISE_ERR_INVALID_ARG;
    const std::string n(name.data ? name.data : "", name.len);
    const bool overlay = (n == "overlay" || n == "overlay_draw") && osd_window_enabled();
    *out = (n == "natives" || n == "keyboard" || n == "async_shapetest" || overlay) ? 1 : 0;
    return VISE_OK;
}

vise_status_t VISE_CALL h_target_image(void*, vise_target_image_info_v1* out)
{
    if (!out || out->size < sizeof *out) return VISE_ERR_INVALID_ARG;
    if (g_base == 0) return VISE_ERR_UNAVAILABLE;
    static constexpr char kBuild[] = "1.0.2.1";
    out->coff_timestamp = g_pe.stamp;
    out->base_address = g_base;
    out->image_size = g_size;
    out->build = {kBuild, sizeof kBuild - 1};
    return VISE_OK;
}

vise_status_t VISE_CALL h_is_menu_open(void*, std::int32_t* out)
{
    if (!out) return VISE_ERR_INVALID_ARG;
    *out = 0;
    return VISE_OK;
}

vise_status_t VISE_CALL h_invoke_native(void*, std::uint64_t hash, vise_native_ctx_v1* c)
{
    if (!c || c->size != sizeof *c || c->arg_count > VISE_NATIVE_MAX_ARGS) return VISE_ERR_INVALID_ARG;
    if (t_in_tick <= 0) return VISE_ERR_UNAVAILABLE; // solo en el hilo de scripts, dentro de un tick
    const auto it = g_handlers.find(hash);
    if (it == g_handlers.end() || it->second == 0) return VISE_ERR_NOT_FOUND;
    std::uint64_t args[VISE_NATIVE_MAX_ARGS + 8] = {};
    std::memcpy(args, c->args, c->arg_count * sizeof(std::uint64_t));
    std::uint64_t results[VISE_NATIVE_MAX_RETURNS] = {};
    Context ctx{args, results, static_cast<std::int32_t>(c->arg_count), static_cast<std::int32_t>(VISE_NATIVE_MAX_RETURNS)};
    reinterpret_cast<Handler>(g_base + it->second)(&ctx);
    std::memcpy(c->returns, results, sizeof results);
    c->return_count = VISE_NATIVE_MAX_RETURNS;
    return VISE_OK;
}

// ---- OSD / overlay 2D (VISE ABI 1.4/1.8) ------------------------------------------------
// El plugin dibuja con la tabla vise_draw_api_v1; aquí se rasteriza en una ventana
// superpuesta con alfa por píxel. No usa D3D ni el render del juego: es una ventana GDI
// transparente del mismo proceso, encima de la del juego. Así el OSD no depende de que
// Vodka/LARP dejen pintar a un mod sobre su swap chain.

struct HudCb {
    std::uint32_t id;
    vise_hud_fn fn;
    void* user;
};
std::mutex g_hud_mutex;
std::vector<HudCb> g_hud_cbs;
std::uint32_t g_next_hud = 1;
std::atomic<bool> g_overlay_started{false};

struct Overlay {
    HWND window = nullptr;
    HDC dc = nullptr;
    HBITMAP bitmap = nullptr;
    std::uint8_t* bits = nullptr;
    int width = 0, height = 0;
    HDC tdc = nullptr;
    HBITMAP tbitmap = nullptr;
    std::uint8_t* tbits = nullptr;
    static constexpr int kTextW = 2048, kTextH = 128;
    std::unordered_map<int, HFONT> fonts;
    vise_draw_api_v1 api{};
    bool drew_any = false;
    int dirty_x0 = 0, dirty_y0 = 0, dirty_x1 = 0, dirty_y1 = 0;
    int prev_x0 = 0, prev_y0 = 0, prev_x1 = 0, prev_y1 = 0;
    bool visible = false;
    int shown_x = INT_MIN, shown_y = INT_MIN, shown_w = 0, shown_h = 0;

    Overlay()
    {
        api.size = sizeof api;
        api.ctx = this;
        api.draw_rect = cb_rect;
        api.draw_rect_outline = cb_rect_outline;
        api.draw_line = cb_line;
        api.draw_text = cb_text;
        api.measure_text = cb_measure;
        api.draw_text_px = cb_text_px;
        api.measure_text_px = cb_measure_px;
    }

    static void VISE_CALL cb_rect(void* c, float x, float y, float w, float h, float r, float g,
                                 float b, float a, float rounding)
    {
        static_cast<Overlay*>(c)->rect(x, y, w, h, r, g, b, a, rounding);
    }
    static void VISE_CALL cb_rect_outline(void* c, float x, float y, float w, float h, float r,
                                          float g, float b, float a, float rounding,
                                          float thickness)
    {
        static_cast<Overlay*>(c)->rect_outline(x, y, w, h, r, g, b, a, rounding, thickness);
    }
    static void VISE_CALL cb_line(void* c, float x1, float y1, float x2, float y2, float r, float g,
                                 float b, float a, float thickness)
    {
        static_cast<Overlay*>(c)->line(x1, y1, x2, y2, r, g, b, a, thickness);
    }
    static void VISE_CALL cb_text(void* c, float x, float y, vise_str_view_t text, float scale,
                                 float r, float g, float b, float a, std::int32_t align)
    {
        static_cast<Overlay*>(c)->text(x, y, text, scale, r, g, b, a, align);
    }
    static void VISE_CALL cb_measure(void* c, vise_str_view_t text, float scale, float* w, float* h)
    {
        static_cast<Overlay*>(c)->measure(text, scale, w, h);
    }
    static void VISE_CALL cb_text_px(void* c, float x, float y, vise_str_view_t text, float size,
                                     std::int32_t weight, float r, float g, float b, float a,
                                     std::int32_t align)
    {
        static_cast<Overlay*>(c)->text_px(x, y, text, size, weight, r, g, b, a, align);
    }
    static void VISE_CALL cb_measure_px(void* c, vise_str_view_t text, float size,
                                       std::int32_t weight, float* w, float* h)
    {
        static_cast<Overlay*>(c)->measure_px(text, size, weight, w, h);
    }

    bool reserve(int W, int H)
    {
        if (W == width && H == height && dc && bitmap && bits) return true;
        if (dc) { DeleteDC(dc); dc = nullptr; }
        if (bitmap) { DeleteObject(bitmap); bitmap = nullptr; }
        bits = nullptr;
        width = height = 0;
        HDC screen = GetDC(nullptr);
        BITMAPINFO bmi{};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = W;
        bmi.bmiHeader.biHeight = -H;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;
        void* p = nullptr;
        dc = CreateCompatibleDC(screen);
        bitmap = CreateDIBSection(screen, &bmi, DIB_RGB_COLORS, &p, nullptr, 0);
        ReleaseDC(nullptr, screen);
        if (!dc || !bitmap || !p) {
            if (dc) { DeleteDC(dc); dc = nullptr; }
            if (bitmap) { DeleteObject(bitmap); bitmap = nullptr; }
            return false;
        }
        SelectObject(dc, bitmap);
        bits = static_cast<std::uint8_t*>(p);
        width = W;
        height = H;
        std::memset(bits, 0, static_cast<std::size_t>(width) * height * 4);
        prev_x0 = prev_y0 = prev_x1 = prev_y1 = 0;
        dirty_x0 = W;
        dirty_y0 = H;
        dirty_x1 = dirty_y1 = 0;
        drew_any = false;
        if (!tdc) {
            HDC screen2 = GetDC(nullptr);
            BITMAPINFO tb{};
            tb.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
            tb.bmiHeader.biWidth = kTextW;
            tb.bmiHeader.biHeight = -kTextH;
            tb.bmiHeader.biPlanes = 1;
            tb.bmiHeader.biBitCount = 32;
            tb.bmiHeader.biCompression = BI_RGB;
            void* tp = nullptr;
            tdc = CreateCompatibleDC(screen2);
            tbitmap = CreateDIBSection(screen2, &tb, DIB_RGB_COLORS, &tp, nullptr, 0);
            ReleaseDC(nullptr, screen2);
            if (tdc && tbitmap && tp) {
                SelectObject(tdc, tbitmap);
                tbits = static_cast<std::uint8_t*>(tp);
            } else {
                if (tdc) { DeleteDC(tdc); tdc = nullptr; }
                if (tbitmap) { DeleteObject(tbitmap); tbitmap = nullptr; }
            }
        }
        return true;
    }

    void mark_dirty(int x0, int y0, int x1, int y1)
    {
        if (x1 <= x0 || y1 <= y0) return;
        drew_any = true;
        if (x0 < dirty_x0) dirty_x0 = x0;
        if (y0 < dirty_y0) dirty_y0 = y0;
        if (x1 > dirty_x1) dirty_x1 = x1;
        if (y1 > dirty_y1) dirty_y1 = y1;
    }

    void begin_frame()
    {
        const int x0 = std::clamp(prev_x0, 0, width);
        const int x1 = std::clamp(prev_x1, 0, width);
        const int y0 = std::clamp(prev_y0, 0, height);
        const int y1 = std::clamp(prev_y1, 0, height);
        if (x1 > x0 && y1 > y0) {
            const std::size_t row_bytes = static_cast<std::size_t>(x1 - x0) * 4;
            for (int y = y0; y < y1; ++y) {
                std::memset(bits + (static_cast<std::size_t>(y) * width + x0) * 4, 0, row_bytes);
            }
        }
        drew_any = false;
        dirty_x0 = width;
        dirty_y0 = height;
        dirty_x1 = 0;
        dirty_y1 = 0;
    }

    void finish_frame()
    {
        prev_x0 = dirty_x0;
        prev_y0 = dirty_y0;
        prev_x1 = dirty_x1;
        prev_y1 = dirty_y1;
    }

    static std::uint8_t clamp_byte(float v)
    {
        const float n = std::round(v * 255.0f);
        return static_cast<std::uint8_t>(n <= 0 ? 0 : n >= 255 ? 255 : n);
    }

    void blend(int x, int y, float r, float g, float b, float a)
    {
        if (x < 0 || y < 0 || x >= width || y >= height || a <= 0) return;
        mark_dirty(x, y, x + 1, y + 1);
        std::uint8_t* p = bits + (static_cast<std::size_t>(y) * width + x) * 4;
        const std::uint32_t sa = clamp_byte(a);
        if (sa == 0) return;
        const std::uint32_t sb = clamp_byte(b * a);
        const std::uint32_t sg = clamp_byte(g * a);
        const std::uint32_t sr = clamp_byte(r * a);
        if (sa >= 255u) {
            p[0] = static_cast<std::uint8_t>(sb);
            p[1] = static_cast<std::uint8_t>(sg);
            p[2] = static_cast<std::uint8_t>(sr);
            p[3] = 255u;
            return;
        }
        const std::uint32_t inv = 255u - sa;
        p[0] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sb + (p[0] * inv + 127u) / 255u));
        p[1] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sg + (p[1] * inv + 127u) / 255u));
        p[2] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sr + (p[2] * inv + 127u) / 255u));
        p[3] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sa + (p[3] * inv + 127u) / 255u));
    }

    void rect(float x, float y, float w, float h, float r, float g, float b, float a, float rounding)
    {
        if (w <= 0 || h <= 0 || a <= 0) return;
        const int x0 = std::max(0, static_cast<int>(std::floor(x)));
        const int y0 = std::max(0, static_cast<int>(std::floor(y)));
        const int x1 = std::min(width, static_cast<int>(std::ceil(x + w)));
        const int y1 = std::min(height, static_cast<int>(std::ceil(y + h)));
        if (x1 <= x0 || y1 <= y0) return;
        const float rad = rounding > 0 ? std::min({rounding, w / 2, h / 2}) : 0.0f;
        if (rad <= 0.0f) {
            const std::uint32_t sa = clamp_byte(a);
            if (sa == 0) return;
            mark_dirty(x0, y0, x1, y1);
            const std::uint32_t sb = clamp_byte(b * a);
            const std::uint32_t sg = clamp_byte(g * a);
            const std::uint32_t sr = clamp_byte(r * a);
            if (sa >= 255u) {
                const std::uint32_t px32 = sb | (sg << 8) | (sr << 16) | 0xFF000000u;
                for (int py = y0; py < y1; ++py) {
                    auto* row32 = reinterpret_cast<std::uint32_t*>(bits + static_cast<std::size_t>(py) * width * 4);
                    for (int px = x0; px < x1; ++px) row32[px] = px32;
                }
            } else {
                const std::uint32_t inv = 255u - sa;
                for (int py = y0; py < y1; ++py) {
                    std::uint8_t* p = bits + (static_cast<std::size_t>(py) * width + x0) * 4;
                    for (int px = x0; px < x1; ++px, p += 4) {
                        p[0] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sb + (p[0] * inv + 127u) / 255u));
                        p[1] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sg + (p[1] * inv + 127u) / 255u));
                        p[2] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sr + (p[2] * inv + 127u) / 255u));
                        p[3] = static_cast<std::uint8_t>(std::min<std::uint32_t>(255u, sa + (p[3] * inv + 127u) / 255u));
                    }
                }
            }
            return;
        }
        for (int py = y0; py < y1; ++py) {
            for (int px = x0; px < x1; ++px) {
                const float cx = px + 0.5f, cy = py + 0.5f;
                const float dx = std::max({x + rad - cx, cx - (x + w - rad), 0.0f});
                const float dy = std::max({y + rad - cy, cy - (y + h - rad), 0.0f});
                if (dx * dx + dy * dy > rad * rad) continue;
                blend(px, py, r, g, b, a);
            }
        }
    }

    void rect_outline(float x, float y, float w, float h, float r, float g, float b, float a,
                      float rounding, float thickness)
    {
        if (a <= 0 || w <= 0 || h <= 0) return;
        const float t = std::max(1.0f, thickness);
        const float rad = std::clamp(rounding, 0.0f, 0.5f * std::min(w, h));
        if (rad <= 0.5f) {
            rect(x, y, w, t, r, g, b, a, 0);
            rect(x, y + h - t, w, t, r, g, b, a, 0);
            rect(x, y + t, t, h - 2 * t, r, g, b, a, 0);
            rect(x + w - t, y + t, t, h - 2 * t, r, g, b, a, 0);
            return;
        }
        // Anti-aliased rounded-rect / circle SDF ring (single-pass blend -> zero knots on translucent rings).
        const float half_t = t * 0.5f;
        const float mx = x + w * 0.5f, my = y + h * 0.5f;
        const float bx = std::max(0.0f, w * 0.5f - rad);
        const float by = std::max(0.0f, h * 0.5f - rad);
        const float pad = half_t + 1.5f;
        const int x0 = std::max(0, static_cast<int>(std::floor(x - pad)));
        const int y0 = std::max(0, static_cast<int>(std::floor(y - pad)));
        const int x1 = std::min(width, static_cast<int>(std::ceil(x + w + pad)));
        const int y1 = std::min(height, static_cast<int>(std::ceil(y + h + pad)));
        for (int py = y0; py < y1; ++py) {
            const float dy = std::max(0.0f, std::fabs((static_cast<float>(py) + 0.5f) - my) - by);
            for (int px = x0; px < x1; ++px) {
                const float dx = std::max(0.0f, std::fabs((static_cast<float>(px) + 0.5f) - mx) - bx);
                const float d = std::fabs(std::hypot(dx, dy) - rad);
                const float cov = std::clamp(half_t + 0.5f - d, 0.0f, 1.0f);
                if (cov > 0.0f) blend(px, py, r, g, b, a * cov);
            }
        }
    }

    void line(float x1, float y1, float x2, float y2, float r, float g, float b, float a,
              float thickness)
    {
        if (a <= 0) return;
        const float dx = x2 - x1, dy = y2 - y1;
        const float len = std::hypot(dx, dy);
        if (len < 1e-4f) return;
        const float ux = dx / len, uy = dy / len;
        const float rad = std::max(0.5f, thickness * 0.5f);
        const bool translucent = (a < 0.99f);
        const float pad = rad + 1.5f;
        const int x0 = std::max(0, static_cast<int>(std::floor(std::min(x1, x2) - pad)));
        const int x3 = std::min(width, static_cast<int>(std::ceil(std::max(x1, x2) + pad)));
        const int y0 = std::max(0, static_cast<int>(std::floor(std::min(y1, y2) - pad)));
        const int y3 = std::min(height, static_cast<int>(std::ceil(std::max(y1, y2) + pad)));
        for (int py = y0; py < y3; ++py) {
            const float cy = static_cast<float>(py) + 0.5f - y1;
            for (int px = x0; px < x3; ++px) {
                const float cx = static_cast<float>(px) + 0.5f - x1;
                const float along = cx * ux + cy * uy;
                float cov = 0.0f;
                if (translucent) {
                    // Butt-capped AA segment prevents bright double-alpha knots where translucent segments meet.
                    const float perp = std::fabs(-cx * uy + cy * ux);
                    const float cov_p = std::clamp(rad + 0.5f - perp, 0.0f, 1.0f);
                    const float cov_a = std::clamp(std::min(along, len - along) + 0.5f, 0.0f, 1.0f);
                    cov = cov_p * cov_a;
                } else {
                    const float cl = std::clamp(along, 0.0f, len);
                    const float d = std::hypot(cx - ux * cl, cy - uy * cl);
                    cov = std::clamp(rad + 0.5f - d, 0.0f, 1.0f);
                }
                if (cov > 0.0f) blend(px, py, r, g, b, a * cov);
            }
        }
    }

    HFONT font(float px, int weight)
    {
        const int size = std::max(1, static_cast<int>(std::lround(px * 10)));
        const int key = size * 4 + std::clamp(weight, 0, 2);
        const auto it = fonts.find(key);
        if (it != fonts.end()) return it->second;
        const int height = -std::max(1, static_cast<int>(std::lround(px)));
        HFONT f = CreateFontW(height, 0, 0, 0, weight == 2 ? FW_BOLD : weight == 1 ? FW_SEMIBOLD : FW_NORMAL,
                              FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                              CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, DEFAULT_PITCH | FF_DONTCARE,
                              L"Segoe UI");
        fonts.emplace(key, f);
        return f;
    }

    static std::wstring wide(vise_str_view_t s)
    {
        if (!s.data || !s.len) return {};
        const int n = MultiByteToWideChar(CP_UTF8, 0, s.data, static_cast<int>(s.len), nullptr, 0);
        if (n <= 0) return {};
        std::wstring w(static_cast<std::size_t>(n), L'\0');
        MultiByteToWideChar(CP_UTF8, 0, s.data, static_cast<int>(s.len), w.data(), n);
        return w;
    }

    bool measure_size(vise_str_view_t s, float px, int weight, float& w, float& h)
    {
        w = h = 0;
        if (!tdc || !tbits || px <= 0) return false;
        const auto text = wide(s);
        if (text.empty()) return false;
        HGDIOBJ old = SelectObject(tdc, font(px, weight));
        SIZE sz{};
        const BOOL ok = GetTextExtentPoint32W(tdc, text.c_str(), static_cast<int>(text.size()), &sz);
        SelectObject(tdc, old);
        if (!ok) return false;
        w = static_cast<float>(sz.cx);
        h = static_cast<float>(sz.cy);
        return true;
    }

    void draw_text(float x, float y, vise_str_view_t s, float px, int weight, float r, float g,
                   float b, float a, int align)
    {
        float w = 0, h = 0;
        if (!measure_size(s, px, weight, w, h) || a <= 0) return;
        const auto text = wide(s);
        const int cw = std::min(kTextW, static_cast<int>(std::ceil(w)) + 8);
        const int ch = std::min(kTextH, static_cast<int>(std::ceil(h)) + 8);
        if (cw <= 0 || ch <= 0) return;
        for (int row = 0; row < ch; ++row)
            std::memset(tbits + static_cast<std::size_t>(row) * kTextW * 4, 0, static_cast<std::size_t>(cw) * 4);
        HGDIOBJ old = SelectObject(tdc, font(px, weight));
        SetTextColor(tdc, RGB(255, 255, 255));
        SetBkMode(tdc, TRANSPARENT);
        SetTextAlign(tdc, TA_LEFT | TA_TOP);
        TextOutW(tdc, 0, 0, text.c_str(), static_cast<int>(text.size()));
        SelectObject(tdc, old);
        float left = x;
        if (align == VISE_TEXT_ALIGN_CENTER) left -= w / 2;
        else if (align == VISE_TEXT_ALIGN_RIGHT) left -= w;
        const int lx = static_cast<int>(std::lround(left)), ty = static_cast<int>(std::lround(y));
        for (int py = 0; py < ch; ++py) {
            const std::uint8_t* src = tbits + static_cast<std::size_t>(py) * kTextW * 4;
            for (int pxx = 0; pxx < cw; ++pxx) {
                const std::uint8_t cov = std::max({src[pxx * 4], src[pxx * 4 + 1], src[pxx * 4 + 2]});
                if (!cov) continue;
                blend(lx + pxx, ty + py, r, g, b, a * (cov / 255.0f));
            }
        }
    }

    void text(float x, float y, vise_str_view_t s, float scale, float r, float g, float b, float a,
              std::int32_t align)
    {
        text_px(x, y, s, 13.0f * scale, 0, r, g, b, a, align);
    }

    void text_px(float x, float y, vise_str_view_t s, float px, std::int32_t weight, float r, float g,
                 float b, float a, std::int32_t align)
    {
        draw_text(x, y, s, px, weight, r, g, b, a, align);
    }

    void measure(vise_str_view_t s, float scale, float* w, float* h)
    {
        measure_px(s, 13.0f * scale, 0, w, h);
    }

    void measure_px(vise_str_view_t s, float px, std::int32_t weight, float* w, float* h)
    {
        float ww = 0, hh = 0;
        measure_size(s, px, weight, ww, hh);
        if (w) *w = ww;
        if (h) *h = hh;
    }

    bool ensure_window()
    {
        if (window) return true;
        static bool registered = false;
        const wchar_t* name = L"FPVIOsdOverlay";
        if (!registered) {
            WNDCLASSEXW wc{};
            wc.cbSize = sizeof wc;
            wc.lpfnWndProc = DefWindowProcW;
            wc.hInstance = GetModuleHandleW(nullptr);
            wc.lpszClassName = name;
            if (!RegisterClassExW(&wc) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return false;
            registered = true;
        }
        window = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST |
                                     WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                                 name, L"", WS_POPUP, 0, 0, 1, 1, nullptr, nullptr,
                                 GetModuleHandleW(nullptr), nullptr);
        return window != nullptr;
    }

    void hide()
    {
        if (window && visible) {
            ShowWindow(window, SW_HIDE);
            visible = false;
        }
    }

    void show(POINT at, int W, int H)
    {
        if (!ensure_window() || !dc) return;
        if (!visible || at.x != shown_x || at.y != shown_y || W != shown_w || H != shown_h) {
            SetWindowPos(window, HWND_TOPMOST, at.x, at.y, W, H,
                         SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER);
            visible = true;
            shown_x = at.x;
            shown_y = at.y;
            shown_w = W;
            shown_h = H;
        }
        SIZE size{W, H};
        POINT src{0, 0};
        BLENDFUNCTION blend{AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
        const HDC screen = GetDC(nullptr);
        const BOOL ok = UpdateLayeredWindow(window, screen, &at, &size, dc, &src, 0, &blend, ULW_ALPHA);
        const DWORD error = ok ? 0 : GetLastError();
        ReleaseDC(nullptr, screen);
        static bool said = false;
        if (!ok && !said) {
            said = true;
            host_log("anfitrion: UpdateLayeredWindow fallo (%lu)", static_cast<unsigned long>(error));
        }
    }
};

struct FindGame {
    DWORD pid;
    HWND skip;
    HWND best;
    long area;
};

BOOL CALLBACK find_game_cb(HWND h, LPARAM lp)
{
    FindGame* f = reinterpret_cast<FindGame*>(lp);
    if (h == f->skip || !IsWindowVisible(h)) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid != f->pid) return TRUE;
    RECT rc{};
    if (!GetClientRect(h, &rc)) return TRUE;
    const long area = (rc.right - rc.left) * (rc.bottom - rc.top);
    if (area > f->area) {
        f->area = area;
        f->best = h;
    }
    return TRUE;
}

HWND find_game_window(HWND skip)
{
    FindGame f{GetCurrentProcessId(), skip, nullptr, 0};
    EnumWindows(find_game_cb, reinterpret_cast<LPARAM>(&f));
    return f.best;
}

bool game_foreground(HWND)
{
    // Wine puede dar el primer plano a otra ventana del mismo proceso (la auxiliar
    // sin título): basta con que el proceso del juego tenga el foco.
    const HWND fg = GetForegroundWindow();
    if (!fg) return false;
    DWORD pid = 0;
    GetWindowThreadProcessId(fg, &pid);
    return pid == GetCurrentProcessId();
}

DWORD WINAPI overlay_thread(void*)
{
    Overlay overlay;
    while (!g_dead) {
        MSG msg{};
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        std::vector<HudCb> cbs;
        {
            std::lock_guard lock(g_hud_mutex);
            cbs = g_hud_cbs;
        }
        HWND game = find_game_window(overlay.window);
        if (cbs.empty() || !game || IsIconic(game) || !game_foreground(game)) {
            overlay.hide();
            Sleep(16);
            continue;
        }
        RECT rc{};
        GetClientRect(game, &rc);
        const int W = rc.right - rc.left, H = rc.bottom - rc.top;
        if (W <= 0 || H <= 0 || !overlay.reserve(W, H)) {
            overlay.hide();
            Sleep(16);
            continue;
        }
        overlay.begin_frame();
        overlay.api.viewport_width = static_cast<float>(W);
        overlay.api.viewport_height = static_cast<float>(H);
        for (const auto& cb : cbs) {
            try { cb.fn(cb.user, &overlay.api); } catch (...) {}
        }
        overlay.finish_frame();
        if (!overlay.drew_any) {
            // Keep overlay hidden when FPV camera is inactive so D3D12 DirectFlip,
            // NVIDIA G-Sync, DLSS Frame Generation, and raw mouse capture stay unobstructed.
            overlay.hide();
            Sleep(32);
            continue;
        }
        POINT at{0, 0};
        ClientToScreen(game, &at);
        overlay.show(at, W, H);
        static bool said_visible = false;
        if (!said_visible && IsWindowVisible(overlay.window)) {
            said_visible = true;
            host_log("anfitrion: OSD visible (%dx%d)", W, H);
        }
        Sleep(16);
    }
    if (overlay.window) {
        DestroyWindow(overlay.window);
        overlay.window = nullptr;
    }
    return 0;
}

void ensure_overlay_thread()
{
    if (g_overlay_started.exchange(true)) return;
    const HANDLE t = CreateThread(nullptr, 0, overlay_thread, nullptr, 0, nullptr);
    if (t) CloseHandle(t);
    else {
        g_overlay_started.store(false);
        host_log("anfitrion: no se pudo crear el hilo del OSD");
    }
}

vise_status_t VISE_CALL h_register_hud(void*, vise_hud_fn fn, void* user, vise_handle_t* out)
{
    if (!fn || !out) return VISE_ERR_INVALID_ARG;
    {
        std::lock_guard lock(g_hud_mutex);
        const std::uint32_t id = g_next_hud++;
        g_hud_cbs.push_back({id, fn, user});
        *out = {id, 1};
    }
    ensure_overlay_thread();
    return VISE_OK;
}

vise_status_t VISE_CALL h_unregister_hud(void*, vise_handle_t h)
{
    std::lock_guard lock(g_hud_mutex);
    const auto it = std::find_if(g_hud_cbs.begin(), g_hud_cbs.end(), [&](const HudCb& c) { return c.id == h.id; });
    if (it == g_hud_cbs.end()) return VISE_ERR_NOT_FOUND;
    g_hud_cbs.erase(it);
    return VISE_OK;
}

vise_host_api_v1 g_host{};

// ---- Teclado: sondeo, solo con el juego en primer plano -------------------------------
void poll_keys(bool (&down)[256])
{
    const HWND fg = GetForegroundWindow();
    DWORD pid = 0;
    if (fg) GetWindowThreadProcessId(fg, &pid);
    const bool focused = pid == GetCurrentProcessId();
    std::vector<KeyCb> cbs;
    {
        std::lock_guard lock(g_cb_mutex);
        cbs = g_keys_cb;
    }
    if (!focused) {
        for (int vk = 8; vk < 255; ++vk) {
            if (!down[vk]) continue;
            down[vk] = false;
            for (const auto& cb : cbs) {
                try { cb.fn(cb.user, static_cast<std::uint32_t>(vk), 0, 0); } catch (...) {}
            }
        }
        return;
    }
    if (cbs.empty()) return;
    std::uint32_t mods = 0;
    if (GetAsyncKeyState(VK_SHIFT) & 0x8000) mods |= VISE_KEY_MOD_SHIFT;
    if (GetAsyncKeyState(VK_CONTROL) & 0x8000) mods |= VISE_KEY_MOD_CTRL;
    if (GetAsyncKeyState(VK_MENU) & 0x8000) mods |= VISE_KEY_MOD_ALT;
    for (int vk = 8; vk < 255; ++vk) {
        if (vk == VK_SHIFT || vk == VK_CONTROL || vk == VK_MENU) continue;
        const bool now = (GetAsyncKeyState(vk) & 0x8000) != 0;
        if (now == down[vk]) continue;
        down[vk] = now;
        for (const auto& cb : cbs) {
            try { cb.fn(cb.user, static_cast<std::uint32_t>(vk), now ? 1 : 0, mods); } catch (...) {}
        }
    }
}

// ---- Arranque -------------------------------------------------------------------------
HMODULE load_plugin()
{
#ifdef FPVI_TEST
    wchar_t path[1024];
    if (!GetEnvironmentVariableW(L"FPVI_TEST_PLUGIN", path, 1024)) return nullptr;
    return LoadLibraryW(path);
#else
    HMODULE m = GetModuleHandleW(L"fpvi_vodka.asi");
    if (!m) m = LoadLibraryW((g_dir + L"fpvi_vodka.asi").c_str());
    return m;
#endif
}

DWORD WINAPI worker(void*)
{
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    calibrate_tsc();
    // The plugin has to be there when the title makes its swap chain, long before its scripts run.
    if (const HMODULE early = load_plugin())
        if (const auto watch = reinterpret_cast<void(__cdecl*)()>(reinterpret_cast<void*>(GetProcAddress(early, "fpvi_plugin_watch_pictures")))) watch();
    host_log("anfitrion: esperando la imagen del juego");
    while (!find_title()) {
        Sleep(500);
        if (g_dead) return 0;
    }
    host_log("anfitrion: imagen 1.0.2.1 en %p (%zx bytes)", reinterpret_cast<void*>(g_base), g_size);
#ifndef FPVI_TEST
    Sleep(2000); // deja que el arranque del juego termine de enlazar
#endif
    const auto t0 = now_us();
    scan_handlers();
    std::size_t unique = 0;
    for (const auto& kv : g_handlers) unique += kv.second != 0;
    host_log("anfitrion: %zu funciones revisadas, %zu comandos de script en %llu ms", g_scanned, unique,
             static_cast<unsigned long long>((now_us() - t0) / 1000));
#ifdef FPVI_TEST
    if (unique < 2) {
#else
    if (unique < 1000) {
#endif
        host_log("anfitrion: faltan comandos; no es la build esperada. No se instala nada.");
        return 0;
    }

#ifndef FPVI_TEST
    // If real VISE (vise_core.dll) is active in this process and already initialized fpvi_vodka.asi,
    // stand down cleanly without installing duplicate script-thread detours.
    if (GetModuleHandleW(L"vise_core.dll") != nullptr) {
        if (HMODULE existing = GetModuleHandleW(L"fpvi_vodka.asi")) {
            using ActiveFn = int (__cdecl*)(void);
            if (auto is_active = reinterpret_cast<ActiveFn>(reinterpret_cast<void*>(GetProcAddress(existing, "fpvi_plugin_is_active")))) {
                if (is_active() != 0) {
                    host_log("anfitrion: VISE activo en el proceso; cediendo fpvi_vodka.asi a VISE");
                    return 0;
                }
            }
        }
    }
#endif

    std::uint8_t* page = near_page(g_base, g_size);
    if (!page) { host_log("anfitrion: no hay pagina cerca de la imagen"); return 0; }
    int rides = 0;
    for (int i = 0; i < 2; ++i) rides += install_ride(i, page) ? 1 : 0;
    if (!rides) { host_log("anfitrion: no se pudo sentar en el hilo de scripts"); return 0; }
    host_log("anfitrion: %d desvio(s) instalado(s)", rides);

    g_host.size = sizeof g_host;
    g_host.abi_major = VISE_ABI_MAJOR;
    g_host.abi_minor = VISE_ABI_MINOR;
    g_host.log = h_log;
    g_host.register_tick = h_register_tick;
    g_host.unregister_tick = h_unregister_tick;
    g_host.query_capability = h_query_capability;
    g_host.invoke_native = h_invoke_native;
    g_host.is_menu_open = h_is_menu_open;
    g_host.target_image = h_target_image;
    g_host.register_key = h_register_key;
    g_host.unregister_key = h_unregister_key;
    g_host.register_hud = h_register_hud;
    g_host.unregister_hud = h_unregister_hud;
    g_api = &g_host;

    const HMODULE plugin = load_plugin();
    if (!plugin) { host_log("anfitrion: no se pudo cargar fpvi_vodka.asi (error %lu)", GetLastError()); return 0; }
    const auto init = reinterpret_cast<vise_plugin_entry_fn>(reinterpret_cast<void*>(GetProcAddress(plugin, "vise_plugin_init")));
    g_shutdown = reinterpret_cast<vise_plugin_shutdown_fn>(reinterpret_cast<void*>(GetProcAddress(plugin, "vise_plugin_shutdown")));
    if (!init) { host_log("anfitrion: fpvi_vodka.asi no exporta vise_plugin_init"); return 0; }
    g_wants_script = reinterpret_cast<int*>(reinterpret_cast<void*>(GetProcAddress(plugin, "fpvi_wants_script")));
    g_on_script = reinterpret_cast<void(__cdecl*)()>(reinterpret_cast<void*>(GetProcAddress(plugin, "fpvi_plugin_on_script")));
    vise_plugin_info_v1 info{};
    info.size = sizeof info;
    info.abi_major = VISE_ABI_MAJOR;
    info.abi_minor = VISE_ABI_MINOR;
    const vise_status_t st = init(&g_host, &info);
    if (st != VISE_OK) {
        if (st == VISE_ERR_ALREADY_REGISTERED) {
            host_log("anfitrion: fpvi_vodka.asi ya estaba activo bajo otro anfitrion VISE");
        } else {
            host_log("anfitrion: el plugin rechazo el arranque (%d)", static_cast<int>(st));
        }
        g_shutdown = nullptr;
        return 0;
    }
    host_log("anfitrion: plugin %.*s %.*s listo", static_cast<int>(info.name.len), info.name.data ? info.name.data : "",
             static_cast<int>(info.version.len), info.version.data ? info.version.data : "");
    g_ready.store(true, std::memory_order_release);

    bool down[256] = {};
    while (!g_dead) {
        poll_keys(down);
        Sleep(16);
    }
    return 0;
}

bool acquire_process_guard()
{
    const DWORD pid = GetCurrentProcessId();
    wchar_t mutex_name[96];
    std::swprintf(mutex_name, 96, L"Local\\FPVI_HOST_ACTIVE_%lu", static_cast<unsigned long>(pid));
    HANDLE h = CreateMutexW(nullptr, FALSE, mutex_name);
    if (h && GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(h);
        return false;
    }
    wchar_t pid_buf[32];
    std::swprintf(pid_buf, 32, L"%lu", static_cast<unsigned long>(pid));
    wchar_t existing[64] = {};
    if (GetEnvironmentVariableW(L"FPVI_HOST_ACTIVE", existing, 64) > 0 &&
        std::wcscmp(existing, pid_buf) == 0) {
        if (h) CloseHandle(h);
        return false;
    }
    SetEnvironmentVariableW(L"FPVI_HOST_ACTIVE", pid_buf);
    // Keep handle alive for the lifetime of this process so subsequent loads observe it.
    static HANDLE s_guard = nullptr;
    s_guard = h;
    (void)s_guard;
    return true;
}

} // namespace

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID)
{
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(inst);
        if (!acquire_process_guard()) {
            return TRUE; // Already active in this process; avoid double-hooking.
        }
        wchar_t path[1024];
        const DWORD n = GetModuleFileNameW(inst, path, 1024);
        std::wstring p(path, n < 1024 ? n : 0);
        g_dir = p.substr(0, p.find_last_of(L"\\/") + 1);
        // Keep DllMain lightweight: spawn the worker thread outside the loader lock.
        const HANDLE t = CreateThread(nullptr, 0, worker, nullptr, 0, nullptr);
        if (t) CloseHandle(t);
    }
    return TRUE;
}
