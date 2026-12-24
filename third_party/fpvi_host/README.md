# fpvi_host — Standalone GPL-3.0 ASI Host Loader

`fpvi_host.cpp` is an independent, optional ASI script-thread host module that loads `fpvi_vodka.asi` on **Vodka / larp** (`build 1.0.2.1`) under Windows or Wine/Proton. It adapts the script-thread host technique from [`d1ll3x3/larp-coop`](https://github.com/d1ll3x3/larp-coop).

## License

This module (`fpvi_host.cpp` and compiled `fpvi_host.asi`) is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**, separately from the FPVI Freeware License that covers the rest of FPVI. See [`LICENSE-GPL-3.0.txt`](LICENSE-GPL-3.0.txt).

## Building from Source (MinGW-w64)

Requires `x86_64-w64-mingw32-g++` and the VISE plugin SDK headers (`vise.h`, plugin ABI 1.8 or newer — not bundled here):

```sh
x86_64-w64-mingw32-g++ \
  -std=c++20 -O2 -Wall -Wextra -Werror -static -s \
  -isystem /path/to/vise-sdk/include \
  -shared fpvi_host.cpp \
  -o fpvi_host.asi \
  -lpsapi -lgdi32 -luser32
```

Place the resulting `fpvi_host.asi` next to `fpvi_vodka.asi` and `fpvi_vodka.ini` in the game's plugin directory.
