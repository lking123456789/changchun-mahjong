"""Discover shareable addresses without contacting an Internet service."""
from dataclasses import dataclass
from functools import lru_cache
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import time

from fastapi import Request


_PRIVATE_NETWORKS = tuple(ipaddress.IPv4Network(value) for value in (
    '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
))
_VIRTUAL_INTERFACE = re.compile(
    r'docker|veth|virbr|vmnet|vbox|hyper-v|vethernet|wsl|vpn|wireguard|'
    r'tailscale|zerotier|hamachi|loopback|virtual|^br-|^tun|^tap|^wg\d|^ppp',
    re.IGNORECASE,
)


@dataclass(frozen=True)
class LanAddress:
    ip: str
    physical: bool = False
    gateway: bool = False
    metric: int = 9999
    virtual: bool = False


def _private_ipv4(value):
    """is_private also includes special-use ranges; only advertise RFC1918."""
    try:
        address = ipaddress.IPv4Address(value)
        return str(address) if any(address in network for network in _PRIVATE_NETWORKS) else None
    except (ValueError, TypeError, ipaddress.AddressValueError):
        return None


def _local_bindable(address):
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind((address, 0))
        return True
    except OSError:
        return False


def _run_json(command):
    options = {'creationflags': subprocess.CREATE_NO_WINDOW} if sys.platform == 'win32' else {}
    try:
        result = subprocess.run(command, capture_output=True, text=True, encoding='utf-8',
                                errors='replace', timeout=4, check=True, **options)
        return json.loads(result.stdout.lstrip('\ufeff'))
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def _windows_native_interfaces():
    """GetAdaptersAddresses is local, fast, and does not start PowerShell/CIM."""
    import ctypes as c
    from ctypes import wintypes as w

    class SocketAddress(c.Structure):
        _fields_ = [('address', c.c_void_p), ('length', c.c_int)]

    class AddressNode(c.Structure):
        pass

    AddressNode._fields_ = [('alignment', c.c_ulonglong), ('next', c.POINTER(AddressNode)),
                           ('socket', SocketAddress)]

    class Adapter(c.Structure):
        pass

    Adapter._fields_ = [
        ('alignment', c.c_ulonglong), ('next', c.POINTER(Adapter)), ('name', c.c_char_p),
        ('unicast', c.POINTER(AddressNode)), ('anycast', c.c_void_p),
        ('multicast', c.c_void_p), ('dns', c.c_void_p), ('dns_suffix', c.c_wchar_p),
        ('description', c.c_wchar_p), ('friendly_name', c.c_wchar_p),
        ('physical_address', c.c_ubyte * 8), ('physical_address_length', w.ULONG),
        ('flags', w.ULONG), ('mtu', w.ULONG), ('if_type', w.ULONG), ('oper_status', w.ULONG),
        ('ipv6_index', w.ULONG), ('zone_indices', w.ULONG * 16), ('prefix', c.c_void_p),
        ('transmit_speed', c.c_ulonglong), ('receive_speed', c.c_ulonglong),
        ('wins', c.c_void_p), ('gateway', c.POINTER(AddressNode)),
        ('ipv4_metric', w.ULONG), ('ipv6_metric', w.ULONG),
    ]
    try:
        get_adapters = c.WinDLL('iphlpapi').GetAdaptersAddresses
        get_adapters.argtypes = [w.ULONG, w.ULONG, c.c_void_p, c.POINTER(Adapter), c.POINTER(w.ULONG)]
        get_adapters.restype = w.ULONG
        size = w.ULONG(15000)
        for _ in range(3):
            buffer = c.create_string_buffer(size.value)
            head = c.cast(buffer, c.POINTER(Adapter))
            code = get_adapters(socket.AF_INET, 0x80, None, head, c.byref(size))
            if code != 111:  # ERROR_BUFFER_OVERFLOW: adapter list grew.
                break
            if size.value > 1024 * 1024:
                return None
        if code != 0:
            return None
        result = []
        node = head
        while node:
            adapter = node.contents
            if adapter.oper_status == 1:  # IfOperStatusUp
                label = f'{adapter.friendly_name or ""} {adapter.description or ""}'
                virtual = bool(_VIRTUAL_INTERFACE.search(label)) or adapter.if_type not in (6, 71)
                address = adapter.unicast
                while address:
                    value = address.contents.socket
                    if value.address and value.length >= 8:
                        raw = c.string_at(value.address, value.length)
                        if int.from_bytes(raw[:2], 'little') == socket.AF_INET:
                            result.append(LanAddress(socket.inet_ntoa(raw[4:8]), not virtual,
                                                     bool(adapter.gateway), adapter.ipv4_metric, virtual))
                    address = address.contents.next
            node = adapter.next
        return result
    except (OSError, AttributeError, ValueError):
        return None


def _windows_interfaces():
    native = _windows_native_interfaces()
    return native if native is not None else _windows_powershell_interfaces()


def _windows_powershell_interfaces():
    # This fixed script only reads adapter state. No shell/user input is interpolated.
    script = r"""
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
    $rows = @(Get-NetIPConfiguration -All | ForEach-Object {
        $config = $_
        if ($config.NetAdapter.Status -eq 'Up') {
            foreach ($addr in $config.IPv4Address) {
                [pscustomobject]@{
                    ip = $addr.IPAddress
                    physical = ($config.NetAdapter.HardwareInterface -eq $true)
                    gateway = ($null -ne $config.IPv4DefaultGateway -and @($config.IPv4DefaultGateway).Count -gt 0)
                    metric = [int]$config.NetIPv4Interface.InterfaceMetric
                    virtual = ($config.NetAdapter.Virtual -eq $true)
                    name = "$($config.InterfaceAlias) $($config.NetAdapter.InterfaceDescription)"
                }
            }
        }
    })
    ConvertTo-Json -InputObject $rows -Compress
    """
    rows = _run_json(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script])
    if not isinstance(rows, list):
        return []
    return [LanAddress(str(row.get('ip', '')), bool(row.get('physical')),
                       bool(row.get('gateway')), _metric(row.get('metric')),
                       bool(row.get('virtual')) or bool(_VIRTUAL_INTERFACE.search(str(row.get('name', '')))))
            for row in rows if isinstance(row, dict)]


def _metric(value):
    try:
        return max(0, int(value))
    except (ValueError, TypeError):
        return 9999


def _posix_interfaces():
    addresses = _run_json(['ip', '-j', '-4', 'address', 'show', 'up'])
    routes = _run_json(['ip', '-j', '-4', 'route', 'show', 'default'])
    gateways = {row.get('dev'): _metric(row.get('metric', 0))
                for row in (routes or []) if isinstance(row, dict)} if isinstance(routes, list) else {}
    if not isinstance(addresses, list):
        return []
    result = []
    for row in addresses:
        if not isinstance(row, dict):
            continue
        name = str(row.get('ifname', ''))
        virtual = bool(_VIRTUAL_INTERFACE.search(name)) or bool((row.get('linkinfo') or {}).get('info_kind'))
        physical = not virtual and (os.path.exists(f'/sys/class/net/{name}/device')
                                    or name.startswith(('eth', 'en', 'wlan', 'wl')))
        for address in row.get('addr_info', []):
            if address.get('family') == 'inet' and address.get('scope') == 'global':
                result.append(LanAddress(str(address.get('local', '')), physical,
                                         name in gateways, gateways.get(name, 9999), virtual))
    return result


def _discover_interfaces():
    # Android may deny interface enumeration even inside PRoot. Accept only a
    # manually supplied private address that this device can actually bind.
    supplied = _private_ipv4(os.environ.get('MAHJONG_LAN_IP'))
    if supplied and _local_bindable(supplied):
        return [LanAddress(supplied, physical=True, gateway=True, metric=0)]
    found = _windows_interfaces() if sys.platform == 'win32' else _posix_interfaces()
    # Termux and stripped-down Linux may not expose `ip`. Resolving our own host
    # is a fallback only; never resolve an arbitrary incoming Host header.
    if not found and sys.platform != 'win32':
        try:
            found = [LanAddress(result[4][0]) for result in
                     socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
        except OSError:
            found = []
    return [item for item in found if _private_ipv4(item.ip) and _local_bindable(item.ip)]


@lru_cache(maxsize=1)
def _cached_interfaces(time_bucket):
    # A short cache avoids starting PowerShell for every lobby/room refresh and
    # still picks up DHCP/Wi-Fi changes without restarting the game server.
    return tuple(_discover_interfaces())


def _host_name(raw):
    if not isinstance(raw, str) or len(raw) > 260:
        return None
    match = re.fullmatch(r'([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::([0-9]{1,5}))?', raw)
    if not match or (match[2] is not None and not 1 <= int(match[2]) <= 65535):
        return None
    return match[1].lower()


def _build_network_info(addresses, *, server, scheme, host_header='', override='', local_names=()):
    valid = [item for item in addresses if _private_ipv4(item.ip)]
    local_ips = {item.ip for item in valid}
    protocol = 'https' if scheme == 'https' else 'http'
    port = server[1] if server and len(server) > 1 else 8768
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
        port = 8768
    suffix = '' if port == (443 if protocol == 'https' else 80) else f':{port}'

    preferred_hosts = []
    request_host = _host_name(host_header)
    # Only a locally assigned address or our own machine name may be reflected.
    # The port always comes from ASGI's actual listening socket, not Host.
    names = {str(name).lower() for name in local_names}
    if request_host in local_ips or (request_host in names and local_ips):
        preferred_hosts.append(request_host)
    override_ip = _private_ipv4(override)
    if override_ip in local_ips:
        preferred_hosts.append(override_ip)
    ranked = sorted((item for item in valid if not item.virtual),
                    key=lambda item: (not item.physical, not item.gateway, item.metric,
                                      int(ipaddress.IPv4Address(item.ip))))
    preferred_hosts.extend(item.ip for item in ranked)
    urls = list(dict.fromkeys(f'{protocol}://{host}{suffix}' for host in preferred_hosts))
    return {'preferred_url': urls[0] if urls else None, 'lan_urls': urls,
            'status': 'available' if urls else 'unavailable'}


def _local_addresses(server, override):
    addresses = list(_cached_interfaces(int(time.monotonic() // 15)))
    # The accepted socket and an explicit override also work when the OS adapter
    # discovery API is unavailable. Verify any override is actually assigned.
    for value in (server[0] if server else None, override):
        address = _private_ipv4(value)
        if address and address not in {item.ip for item in addresses} and _local_bindable(address):
            addresses.append(LanAddress(address))
    return addresses


def get_local_network_info(port=8768):
    """CLI/launcher discovery, with the same validation as the HTTP endpoint."""
    override = os.environ.get('MAHJONG_LAN_HOST', '').strip()
    server = ('0.0.0.0', port)
    return _build_network_info(_local_addresses(server, override), server=server,
                               scheme='http', override=override)


def get_network_info(request: Request):
    server = request.scope.get('server')
    override = os.environ.get('MAHJONG_LAN_HOST', '').strip()
    addresses = _local_addresses(server, override)
    hostname = socket.gethostname().lower()
    names = {hostname, hostname.split('.')[0], f'{hostname.split(".")[0]}.local'}
    names -= {'localhost', 'localhost.local', ''}
    return _build_network_info(addresses, server=server, scheme=request.scope.get('scheme'),
                               host_header=request.headers.get('host', ''), override=override,
                               local_names=names)
