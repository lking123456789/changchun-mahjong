"""Memory-only result retention, bounded by one percent of server RAM."""
from __future__ import annotations

import ctypes
import os
import sys
from dataclasses import fields, is_dataclass
from pathlib import Path

HISTORY_MEMORY_FRACTION = 0.01


def _read_limit(path):
    try:
        value = Path(path).read_text(encoding='ascii').strip()
        number = int(value)
        return number if 0 < number < 2 ** 60 else None
    except (OSError, ValueError):
        return None


def memory_capacity_bytes():
    """Physical RAM, capped by a Linux container's memory limit if present."""
    limits = []
    if os.name == 'nt':
        class MemoryStatus(ctypes.Structure):
            _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in (
                    'total_phys', 'avail_phys', 'total_page_file', 'avail_page_file',
                    'total_virtual', 'avail_virtual', 'avail_extended_virtual')]
        status = MemoryStatus()
        status.length = ctypes.sizeof(status)
        try:
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                limits.append(status.total_phys)
        except (AttributeError, OSError):
            pass
    else:
        try:
            limits.append(os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE'))
        except (AttributeError, OSError, ValueError):
            pass
        # The mount roots cover Docker/Podman. A nested cgroup also covers a
        # systemd service limit where the process does not see a private root.
        paths = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']
        try:
            for line in Path('/proc/self/cgroup').read_text(encoding='ascii').splitlines():
                _, controllers, relative = line.split(':', 2)
                relative = relative.lstrip('/')
                if '..' in Path(relative).parts:
                    continue
                if not controllers:
                    paths.append(str(Path('/sys/fs/cgroup') / relative / 'memory.max'))
                elif 'memory' in controllers.split(','):
                    paths.append(str(Path('/sys/fs/cgroup/memory') / relative / 'memory.limit_in_bytes'))
        except (OSError, ValueError):
            pass
        limits.extend(value for path in paths if (value := _read_limit(path)) is not None)
    # Conservative fallback on an unusual host; never silently disable limits.
    return min((value for value in limits if value > 0), default=512 * 1024 ** 2)


def history_budget():
    return max(1, int(memory_capacity_bytes() * HISTORY_MEMORY_FRACTION))


def _deep_size(value, seen):
    marker = id(value)
    if marker in seen:
        return 0
    seen.add(marker)
    size = sys.getsizeof(value)
    if isinstance(value, dict):
        return size + sum(_deep_size(k, seen) + _deep_size(v, seen) for k, v in value.items())
    if isinstance(value, (list, tuple, set, frozenset)):
        return size + sum(_deep_size(item, seen) for item in value)
    if is_dataclass(value) and not isinstance(value, type):
        return size + sum(_deep_size(getattr(value, f.name), seen) for f in fields(value)
                          if f.name != 'next_round_lock')
    # Only traverse our game objects, never an event loop, transport or lock.
    if type(value).__module__.startswith(('game.', 'backend.game.')) and hasattr(value, '__dict__'):
        return size + _deep_size(vars(value), seen)
    return size


def history_size(room):
    """Include active history, and all retained game data of completed rooms."""
    if room.status == 'ended' and room.match_complete:
        return _deep_size(room, set())
    return _deep_size(room.hand_results, set()) if room.hand_results else 0
