"""LAN links must point at local usable interfaces, even with a hostile Host."""
import subprocess

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from starlette.requests import Request

from api import network_info as net
from api import routes


def test_android_manual_ip_requires_local_private_bind(monkeypatch):
    monkeypatch.setenv('MAHJONG_LAN_IP','192.168.1.50')
    monkeypatch.setattr(net,'_local_bindable',lambda ip:ip=='192.168.1.50')
    assert net._discover_interfaces()[0].ip=='192.168.1.50'


def test_android_override_rejects_nonlocal_address(monkeypatch):
    monkeypatch.setenv('MAHJONG_LAN_IP','192.168.1.99')
    monkeypatch.setattr(net,'_local_bindable',lambda ip:False)
    assert net._discover_interfaces()==[]


def info(addresses=None, **kwargs):
    defaults = dict(server=('0.0.0.0', 8768), scheme='http', host_header='localhost:8768')
    defaults.update(kwargs)
    return net._build_network_info(addresses or [net.LanAddress('192.168.1.20', True, True, 25)], **defaults)


def test_physical_gateway_first_and_virtual_interfaces_excluded():
    result = info([
        net.LanAddress('172.20.0.1', False, True, 1, True),
        net.LanAddress('10.0.0.1', True, False, 1),
        net.LanAddress('192.168.1.20', True, True, 25),
        net.LanAddress('192.168.1.20', True, True, 25),
        net.LanAddress('192.168.2.20', False, True, 2),
    ])
    assert result == {'preferred_url': 'http://192.168.1.20:8768', 'lan_urls': [
        'http://192.168.1.20:8768', 'http://10.0.0.1:8768', 'http://192.168.2.20:8768'], 'status': 'available'}


@pytest.mark.parametrize('address', ['127.0.0.1', '0.0.0.0', '169.254.2.3', '8.8.8.8',
                                      '100.64.1.1', '192.0.0.8', '224.0.0.1', '::1', 'fd00::1'])
def test_special_and_public_addresses_are_never_advertised(address):
    result = net._build_network_info([net.LanAddress(address)], server=('0.0.0.0', 8768),
                                     scheme='http', host_header=address, override=address)
    assert result == {'preferred_url': None, 'lan_urls': [], 'status': 'unavailable'}


@pytest.mark.parametrize('host', [
    'evil.example:8768', '8.8.8.8:8768', '192.168.1.99:8768',
    '192.168.1.20@evil.example', '192.168.1.20/evil', '192.168.1.20\\evil',
    '192.168.1.20?x=1', '192.168.1.20#evil', '192.168.1.20:70000',
    '192.168.1.20:0', '192.168.1.20:8768,evil.example', '[::1]:8768',
])
def test_bad_or_nonlocal_host_cannot_change_the_url(host):
    assert info(host_header=host)['preferred_url'] == 'http://192.168.1.20:8768'


def test_current_lan_interface_wins_over_default_and_override():
    result = info([net.LanAddress('192.168.1.20', True, True, 10),
                   net.LanAddress('10.1.1.20', True, True, 50)],
                  host_header='10.1.1.20:8768', override='192.168.1.20')
    assert result['preferred_url'] == 'http://10.1.1.20:8768'


def test_request_machine_name_preserves_origin_without_resolving_arbitrary_domains():
    result = info(host_header='Gaming-PC.local:8768', local_names={'gaming-pc', 'gaming-pc.local'})
    assert result['preferred_url'] == 'http://gaming-pc.local:8768'


def test_port_and_scheme_are_taken_from_server_not_host():
    assert info(host_header='192.168.1.20:1')['preferred_url'] == 'http://192.168.1.20:8768'
    assert info(server=('0.0.0.0', 80))['preferred_url'] == 'http://192.168.1.20'
    assert info(server=('0.0.0.0', 443), scheme='https')['preferred_url'] == 'https://192.168.1.20'
    assert info(server=('0.0.0.0', 8443), scheme='https')['preferred_url'] == 'https://192.168.1.20:8443'
    assert info(server=('0.0.0.0', 'evil'), scheme='javascript')['preferred_url'] == 'http://192.168.1.20:8768'


def test_explicit_local_override_can_select_virtual_interface():
    result = info([net.LanAddress('192.168.1.20', True, True),
                   net.LanAddress('10.1.1.20', False, True, 1, True)], override='10.1.1.20')
    assert result['preferred_url'] == 'http://10.1.1.20:8768'


@pytest.mark.parametrize('override', ['https://evil.example', '192.168.1.20:1234',
                                     '192.168.1.20/path', '192.168.1.99', '8.8.8.8'])
def test_override_must_be_a_current_local_ipv4(override):
    assert info(override=override)['preferred_url'] == 'http://192.168.1.20:8768'


def test_windows_detects_vpn_and_hardware_adapters(monkeypatch):
    monkeypatch.setattr(net, '_run_json', lambda command: [
        {'ip': '192.168.1.20', 'physical': True, 'gateway': True, 'metric': 25, 'name': 'Wi-Fi Intel'},
        {'ip': '10.2.0.2', 'physical': False, 'gateway': True, 'metric': 1, 'name': 'TAP VPN'},
        {'ip': '172.16.0.2', 'physical': False, 'gateway': False, 'virtual': True, 'name': 'Adapter'},
    ])
    adapters = net._windows_powershell_interfaces()
    assert adapters[0].physical and not adapters[0].virtual
    assert adapters[1].virtual and adapters[2].virtual
    assert info(adapters)['lan_urls'] == ['http://192.168.1.20:8768']


def test_linux_android_interfaces_and_default_route(monkeypatch):
    replies = iter([
        [{'ifname': 'wlan0', 'addr_info': [{'family': 'inet', 'scope': 'global', 'local': '192.168.1.20'}]},
         {'ifname': 'docker0', 'addr_info': [{'family': 'inet', 'scope': 'global', 'local': '172.17.0.1'}]},
         {'ifname': 'lo', 'addr_info': [{'family': 'inet', 'scope': 'host', 'local': '127.0.0.1'}]}],
        [{'dev': 'wlan0', 'gateway': '192.168.1.1', 'metric': 50}],
    ])
    monkeypatch.setattr(net, '_run_json', lambda command: next(replies))
    adapters = net._posix_interfaces()
    assert len(adapters) == 2 and adapters[0].gateway and adapters[0].physical
    assert info(adapters)['lan_urls'] == ['http://192.168.1.20:8768']


@pytest.mark.parametrize('error', [FileNotFoundError(), subprocess.TimeoutExpired('ip', 4),
                                 subprocess.CalledProcessError(1, 'ip')])
def test_missing_or_failed_os_commands_are_nonfatal(monkeypatch, error):
    def fail(*args, **kwargs):
        raise error
    monkeypatch.setattr(net.subprocess, 'run', fail)
    assert net._run_json(['ip']) is None


def test_fallback_filters_stale_and_special_addresses(monkeypatch):
    monkeypatch.setattr(net.sys, 'platform', 'linux')
    monkeypatch.setattr(net, '_windows_interfaces', lambda: [])
    monkeypatch.setattr(net, '_posix_interfaces', lambda: [])
    monkeypatch.setattr(net.socket, 'getaddrinfo', lambda *args: [
        (None, None, None, None, (value, 0))
        for value in ['192.168.1.20', '192.168.1.21', '127.0.0.1', '169.254.2.3']])
    monkeypatch.setattr(net, '_local_bindable', lambda address: address == '192.168.1.20')
    assert [item.ip for item in net._discover_interfaces()] == ['192.168.1.20']


def test_windows_uses_fast_native_discovery_before_powershell(monkeypatch):
    expected = [net.LanAddress('192.168.1.20', True, True)]
    monkeypatch.setattr(net, '_windows_native_interfaces', lambda: expected)
    monkeypatch.setattr(net, '_windows_powershell_interfaces', lambda: pytest.fail('native worked'))
    assert net._windows_interfaces() == expected


def test_windows_native_failure_uses_bounded_fallback(monkeypatch):
    expected = [net.LanAddress('192.168.1.20', True, True)]
    monkeypatch.setattr(net, '_windows_native_interfaces', lambda: None)
    monkeypatch.setattr(net, '_windows_powershell_interfaces', lambda: expected)
    assert net._windows_interfaces() == expected


def test_windows_failed_detection_does_not_offer_unknown_virtual_adapter(monkeypatch):
    monkeypatch.setattr(net.sys, 'platform', 'win32')
    monkeypatch.setattr(net, '_windows_interfaces', lambda: [])
    monkeypatch.setattr(net.socket, 'getaddrinfo', lambda *args: pytest.fail('do not guess adapter kind'))
    assert net._discover_interfaces() == []


@pytest.fixture
def cached_discovery(monkeypatch):
    monkeypatch.setattr(net, '_cached_interfaces', lambda bucket: ())
    monkeypatch.setattr(net, '_local_bindable', lambda address: False)
    monkeypatch.delenv('MAHJONG_LAN_HOST', raising=False)


def test_endpoint_discovery_failure_is_empty_and_does_not_touch_rooms(cached_discovery):
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    room_ids = list(routes.room_manager._rooms)
    with TestClient(app, base_url='http://localhost:8768') as client:
        response = client.get('/api/network-info')
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    assert response.json() == {'preferred_url': None, 'lan_urls': [], 'status': 'unavailable'}
    assert list(routes.room_manager._rooms) == room_ids


def test_server_socket_can_recover_from_discovery_failure(cached_discovery, monkeypatch):
    monkeypatch.setattr(net, '_local_bindable', lambda address: address == '192.168.1.20')
    request = Request({'type': 'http', 'server': ('192.168.1.20', 8768), 'scheme': 'http',
                       'headers': [(b'host', b'192.168.1.20:8768')]})
    assert net.get_network_info(request)['preferred_url'] == 'http://192.168.1.20:8768'


def test_launcher_public_helper_uses_same_discovery_and_override(cached_discovery, monkeypatch):
    monkeypatch.setenv('MAHJONG_LAN_HOST', '192.168.1.20')
    monkeypatch.setattr(net, '_local_bindable', lambda address: address == '192.168.1.20')
    assert net.get_local_network_info(port=9000) == {
        'preferred_url': 'http://192.168.1.20:9000',
        'lan_urls': ['http://192.168.1.20:9000'], 'status': 'available'}


def test_override_validated_with_local_bind_when_discovery_fails(cached_discovery, monkeypatch):
    monkeypatch.setenv('MAHJONG_LAN_HOST', '192.168.1.20')
    monkeypatch.setattr(net, '_local_bindable', lambda address: address == '192.168.1.20')
    request = Request({'type': 'http', 'server': ('127.0.0.1', 8768), 'scheme': 'http',
                       'headers': [(b'host', b'localhost:8768')]})
    assert net.get_network_info(request)['lan_urls'] == ['http://192.168.1.20:8768']


def test_discovery_cache_is_refreshed_instead_of_permanently_fixing_wifi_address(monkeypatch):
    net._cached_interfaces.cache_clear()
    calls = []
    def discover():
        calls.append(True)
        return [net.LanAddress(f'192.168.1.{len(calls)}')]
    monkeypatch.setattr(net, '_discover_interfaces', discover)
    assert net._cached_interfaces(1) == net._cached_interfaces(1)
    assert net._cached_interfaces(2) != net._cached_interfaces(1)
    assert len(calls) == 3
    net._cached_interfaces.cache_clear()
