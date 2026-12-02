"""Windows-friendly launcher that prints LAN access and preserves a running game."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import socket
import sys
import threading
import time
import webbrowser
from urllib.error import URLError
from urllib.request import urlopen
from urllib.parse import urlsplit

# Use the same module namespace as backend.main.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from api.network_info import get_local_network_info


def valid_port(value):
    number = int(value)
    if not 1 <= number <= 65535:
        raise argparse.ArgumentTypeError('port must be between 1 and 65535')
    return number


def existing_game(port, host='127.0.0.1'):
    try:
        with urlopen(f'http://{host}:{port}/openapi.json', timeout=1.5) as response:
            document = json.loads(response.read(256 * 1024))
        return isinstance(document, dict) and document.get('info', {}).get('title') == 'Mahjong Game'
    except (OSError, URLError, ValueError):
        return False


def port_occupied(port, host='127.0.0.1'):
    try:
        with socket.create_connection((host, port), timeout=.5):
            return True
    except OSError:
        return False


def restore_preparation_rooms(payload):
    """Optional in-memory handoff of waiting seats, never scores or results."""
    from api.routes import room_manager
    from game.room_manager import Room, validate_display_name, validate_player_id, validate_seat_count
    if not isinstance(payload, dict) or set(payload) != {'rooms'} or not isinstance(payload['rooms'], list):
        raise ValueError('Expected preparation room settings only')
    allowed = {'id', 'name', 'host_id', 'seats', 'seat_count', 'circles', 'starting_score', 'player_names', 'kicked_player_ids'}
    prepared = []
    for item in payload['rooms']:
        if not isinstance(item, dict) or set(item) - allowed:
            raise ValueError('Score/history fields are not accepted by the launcher')
        count = item.get('seat_count', 4)
        validate_seat_count(count)
        seats = item.get('seats')
        if not isinstance(seats, list) or len(seats) != count:
            raise ValueError('Invalid preparation seats')
        ids = [pid for pid in seats if pid is not None]
        if len(ids) != len(set(ids)):
            raise ValueError('Duplicate preparation player')
        for pid in ids:
            if not isinstance(pid, str):
                raise ValueError('Invalid player')
            if not pid.startswith('ai_player_'):
                validate_player_id(pid)
        humans = [pid for pid in ids if not pid.startswith('ai_player_')]
        if item.get('host_id') not in humans:
            raise ValueError('Preparation host must be seated')
        kicked = item.get('kicked_player_ids', [])
        if not isinstance(kicked, list) or any(not isinstance(pid, str) or pid in ids for pid in kicked):
            raise ValueError('Invalid removed-player list')
        for pid in kicked:
            validate_player_id(pid)
        names = item.get('player_names', {})
        if not isinstance(names, dict) or any(pid not in ids for pid in names):
            raise ValueError('Invalid preparation names')
        names = {pid: validate_display_name(name) for pid, name in names.items()}
        room_id = item.get('id')
        if not isinstance(room_id, str) or not room_id or len(room_id) > 80:
            raise ValueError('Invalid preparation room id')
        # A new Room has no game_state, score, history or ready confirmations.
        room = Room(id=room_id, name=item.get('name') or '好友房',
                    seats=list(seats), seat_count=count, human_players=humans,
                    host_id=item['host_id'], player_names=names, managed=True,
                    kicked_player_ids=set(kicked),
                    circles=item.get('circles', 1), starting_score=item.get('starting_score', 0))
        from game.room_manager import validate_starting_score, CIRCLE_OPTIONS
        validate_starting_score(room.starting_score)
        if type(room.circles) is not int or room.circles not in CIRCLE_OPTIONS:
            raise ValueError('Invalid circle setting')
        prepared.append(room)
    for room in prepared:
        room_manager._rooms[room.id] = room
    return len(prepared)


def open_when_ready(address, port, host, stop):
    deadline = time.monotonic() + 60
    while not stop.is_set() and time.monotonic() < deadline:
        if existing_game(port, host):
            if not stop.is_set():
                webbrowser.open(address, new=2)
            return
        if stop.wait(.3):
            return


def main(argv=None):
    parser = argparse.ArgumentParser(description='Start Mahjong for this computer and same-Wi-Fi phones.')
    parser.add_argument('--port', type=valid_port, default=8768)
    parser.add_argument('--show-only', action='store_true', help='Print access addresses without starting or stopping a server.')
    parser.add_argument('--open-browser', action='store_true', help='Open the LAN lobby in the default browser once ready.')
    parser.add_argument('--prepared-stdin', action='store_true', help='Read waiting-room settings from an anonymous input pipe; scores are forbidden.')
    args = parser.parse_args(argv)
    info = get_local_network_info(args.port)
    address = info.get('preferred_url')
    if not address:
        print('No LAN address detected. Connect to Wi-Fi and try again.', file=sys.stderr)
        return 1
    host = urlsplit(address).hostname
    print(f'Computer / phone (same Wi-Fi): {address}', flush=True)
    if args.show_only:
        return 0
    if existing_game(args.port, host):
        print('The Mahjong service is already running. Existing rooms are kept.', flush=True)
        if args.open_browser:
            webbrowser.open(address, new=2)
        return 0
    if port_occupied(args.port, host):
        print(f'Port {args.port} is occupied by another service. Choose a different --port.', file=sys.stderr)
        return 1
    if args.prepared_stdin:
        raw = sys.stdin.buffer.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError('Preparation payload too large')
        restore_preparation_rooms(json.loads(raw.decode('utf-8')))
    print('Keep this service running while phones are playing.', flush=True)
    import uvicorn
    stop = threading.Event()
    if args.open_browser:
        threading.Thread(target=open_when_ready, args=(address, args.port, host, stop), daemon=True).start()
    try:
        uvicorn.run('backend.main:app', host=host, port=args.port)
    finally:
        stop.set()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
