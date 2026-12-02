from unittest.mock import Mock

import pytest
import launch


@pytest.fixture
def environment(monkeypatch):
    monkeypatch.setattr(launch, 'get_local_network_info', lambda port: {
        'preferred_url': f'http://192.168.1.20:{port}',
        'lan_urls': [f'http://192.168.1.20:{port}'], 'status': 'available'})
    monkeypatch.setattr(launch, 'existing_game', lambda _port, _host: False)
    monkeypatch.setattr(launch, 'port_occupied', lambda _port, _host: False)
    import uvicorn
    run = Mock()
    monkeypatch.setattr(uvicorn, 'run', run)
    return run


def test_print_only_does_not_start_or_stop_any_service(environment, capsys):
    assert launch.main(['--show-only', '--port', '8878']) == 0
    assert 'http://192.168.1.20:8878' in capsys.readouterr().out
    environment.assert_not_called()


def test_existing_game_is_reused_without_losing_rooms(environment, monkeypatch, capsys):
    monkeypatch.setattr(launch, 'existing_game', lambda _port, _host: True)
    assert launch.main([]) == 0
    assert 'Existing rooms are kept' in capsys.readouterr().out
    environment.assert_not_called()


def test_foreign_service_is_not_replaced(environment, monkeypatch):
    monkeypatch.setattr(launch, 'port_occupied', lambda _port, _host: True)
    assert launch.main([]) == 1
    environment.assert_not_called()


def test_existing_service_opens_current_lan_lobby(environment, monkeypatch):
    monkeypatch.setattr(launch, 'existing_game', lambda *_: True)
    browser = Mock()
    monkeypatch.setattr(launch.webbrowser, 'open', browser)
    assert launch.main(['--open-browser']) == 0
    browser.assert_called_once_with('http://192.168.1.20:8768', new=2)
    environment.assert_not_called()


def test_browser_waits_for_readiness(monkeypatch):
    probe = Mock(side_effect=[False, True])
    stop = Mock()
    stop.is_set.return_value = False
    stop.wait.return_value = False
    browser = Mock()
    monkeypatch.setattr(launch, 'existing_game', probe)
    monkeypatch.setattr(launch.webbrowser, 'open', browser)
    launch.open_when_ready('http://192.168.1.20:8768',8768,'192.168.1.20',stop)
    assert probe.call_count == 2
    stop.wait.assert_called_once()
    browser.assert_called_once_with('http://192.168.1.20:8768',new=2)


def test_new_game_listens_for_other_lan_devices(environment):
    assert launch.main([]) == 0
    environment.assert_called_once_with('backend.main:app', host='192.168.1.20', port=8768)


def test_preparation_handoff_keeps_seats_but_never_scores_or_ready_votes(monkeypatch):
    from api import routes
    from game.room_manager import RoomManager
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    payload = {'rooms': [{'id':'qa-room','name':'QA','host_id':'host','seats':['host','guest',None],
                          'seat_count':3,'player_names':{'host':'房主','guest':'朋友'}}]}
    assert launch.restore_preparation_rooms(payload) == 1
    room = manager.get_room('qa-room')
    assert room.seats == ['host','guest',None] and room.starting_score == 0
    assert room.game_state is None and not room.hand_results and not room.cumulative_scores
    assert not room.preparation_ready_ids


def test_preparation_handoff_rejects_financial_records(monkeypatch):
    from api import routes
    from game.room_manager import RoomManager
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    with pytest.raises(ValueError):
        launch.restore_preparation_rooms({'rooms':[{'id':'bad','cumulative_scores':{'host':50}}]})
    assert not manager.get_rooms()


@pytest.mark.parametrize('port', ['0', '65536', 'no-port'])
def test_invalid_ports_rejected(environment, port):
    with pytest.raises(SystemExit):
        launch.main(['--port', port])
    environment.assert_not_called()
