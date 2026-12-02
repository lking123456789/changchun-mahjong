"""Room preparation, explicit seats, match settings and score history."""
from __future__ import annotations

import uuid
import random
import asyncio
from itertools import permutations
from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional
from .game_state import GameState, PLAYER_CONTROL_FIELDS
from .history_memory import history_size, history_budget

MAX_PLAYERS = 4
INITIAL_CHIPS = 0
CIRCLE_OPTIONS = (1, 2, 4, 8)
SEAT_SHUFFLE_EVERY_CIRCLES = 4
MAX_STARTING_SCORE = 1_000_000
_UNSET = object()


def validate_starting_score(starting_score):
    if type(starting_score) is not int or not 0 <= starting_score <= MAX_STARTING_SCORE:
        raise ValueError('起始分数请输入 0 至 1000000 之间的整数。')


def validate_seat_count(seat_count):
    if type(seat_count) is not int or seat_count not in (3, 4):
        raise ValueError('人数请选择 3 人或 4 人。')


def validate_display_name(display_name):
    if not isinstance(display_name, str):
        raise ValueError('昵称请输入 1 至 16 个字符。')
    name = display_name.strip()
    if not 1 <= len(name) <= 16 or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name):
        raise ValueError('昵称请输入 1 至 16 个字符，不能包含控制字符。')
    return name


def validate_player_id(player_id):
    if not isinstance(player_id, str) or not player_id.strip() or len(player_id) > 100 or player_id.startswith('ai_player_'):
        raise ValueError('请输入有效的玩家标识。')


def _historical_outcome(hand):
    """Resolve identities from that hand's snapshot, never today's seat order."""
    settlement = hand.get('settlement') or {}

    def player_at(index):
        if type(index) is not int:
            return None
        for rows in (hand.get('seats') or [], settlement.get('rows') or []):
            for row in rows:
                if row.get('seat_index') == index and row.get('player_id'):
                    return row['player_id']
        return None

    win_type = hand.get('win_type') or settlement.get('win_type')
    mode = settlement.get('payment_mode')
    winner = (hand['winner_id'] if 'winner_id' in hand else
              player_at(hand.get('winner_idx', settlement.get('winner_idx'))))
    if not winner or win_type == '流局' or mode == 'draw':
        return None, None, None
    discarder = hand.get('win_discarder_id') or player_at(
        hand.get('win_discarder_idx') if hand.get('win_discarder_idx') is not None
        else settlement.get('discarder_idx'))
    ron = hand.get('win_ron')
    if not isinstance(ron, bool):
        if win_type in ('自摸', '通宝胡', '摸宝胡') or mode == 'self_draw':
            ron = False
        elif win_type in ('点炮', '点炮胡', '荣和') or mode in ('split', 'cover') or discarder:
            ron = True
        else:
            ron = None
    return winner, ron, discarder if ron is True and discarder != winner else None


@dataclass
class Room:
    id: str
    name: str
    human_players: list[str] = field(default_factory=list)
    game_state: Optional[GameState] = None
    status: str = 'waiting'
    created_at: datetime = field(default_factory=datetime.utcnow)
    cumulative_scores: dict = field(default_factory=dict)
    round_number: int = 0
    dealer_idx: int = 0
    round_wind_idx: int = 0
    dealer_advances: int = 0
    last_chip_changes: dict = field(default_factory=dict)
    host_id: Optional[str] = None
    seats: list[Optional[str]] = field(default_factory=lambda: [None] * MAX_PLAYERS)
    seat_count: int = MAX_PLAYERS
    circles: int = 1
    managed: bool = False
    hand_results: list[dict] = field(default_factory=list)
    starting_score: int = INITIAL_CHIPS
    next_seats: Optional[list[str]] = None
    last_seat_shuffle_after_circle: int = 0
    # A legacy human takeover inherits that bot's record without rewriting history.
    player_predecessors: dict[str, list[str]] = field(default_factory=dict)
    player_names: dict[str, str] = field(default_factory=dict)
    next_round_ready_ids: set[str] = field(default_factory=set)
    next_round_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
    rematch_room_id: Optional[str] = None
    rematch_source_id: Optional[str] = None
    rematch_required_ids: list[str] = field(default_factory=list)
    rematch_returned_ids: set[str] = field(default_factory=set)
    preparation_ready_ids: set[str] = field(default_factory=set)
    player_controls: dict[str, dict[str, bool]] = field(default_factory=dict)
    kicked_player_ids: set[str] = field(default_factory=set)
    completed_at: Optional[datetime] = None

    def __post_init__(self):
        validate_seat_count(self.seat_count)
        if self.seat_count == 3 and self.seats == [None] * MAX_PLAYERS:
            self.seats = [None] * self.seat_count

    def controls_for(self, player_id):
        saved = self.player_controls.get(player_id, {})
        return {name: saved.get(name, False) for name in PLAYER_CONTROL_FIELDS}

    def set_player_controls(self, player_id, changes):
        self.ensure_seats()
        if player_id not in self.human_players or player_id not in self.seats or player_id.startswith('ai_player_'):
            raise PermissionError('只能设置本桌自己的操作偏好。')
        if (not isinstance(changes, dict) or not changes
                or any(name not in PLAYER_CONTROL_FIELDS or type(value) is not bool for name, value in changes.items())):
            raise ValueError('操作偏好必须是有效的开关值。')
        controls = {**self.controls_for(player_id), **changes}
        self.player_controls[player_id] = controls
        if self.game_state:
            player = next((p for p in self.game_state.players if p.id == player_id), None)
            if player:
                for name, value in controls.items():
                    setattr(player, name, value)
                # Returning control makes any still-pending bao confirmation manual.
                pending = self.game_state.pending_bao_win
                if changes.get('auto_play') is False and pending and self.game_state.players[pending['player_idx']].id == player_id:
                    pending['require_confirmation'] = True
        return dict(controls)

    @property
    def preparation_required_ids(self):
        return [pid for pid in self.next_round_required_ids if pid != self.host_id]

    @property
    def next_round_required_ids(self):
        self.ensure_seats()
        # A disconnected human may temporarily be AI-controlled, but still
        # decides personally whether to continue after reviewing the result.
        return [pid for pid in self.seats if pid and not pid.startswith('ai_player_')]

    def display_name(self, player_id):
        if player_id in self.player_names:
            return self.player_names[player_id]
        if player_id.startswith('ai_player_'):
            number = player_id.removeprefix('ai_player_')
            return f'电脑 {int(number) + 1}' if number.isdigit() else '电脑'
        return f'牌友 {player_id[-4:]}'

    def ensure_seats(self):
        """Migrate legacy room fixtures and old callers without moving known seats."""
        if any(self.seats):
            return
        if self.game_state:
            self.seats = [p.id for p in self.game_state.players]
            self.seat_count = len(self.seats)
        else:
            self.seats[:len(self.human_players)] = self.human_players[:self.seat_count]
        if self.host_id is None and self.human_players:
            self.host_id = self.human_players[0]

    @property
    def player_count(self):
        return len(self.human_players)

    @property
    def is_full(self):
        self.ensure_seats()
        return all(self.seats) if self.managed else len(self.human_players) >= self.seat_count

    @property
    def completed_circles(self):
        return self.dealer_advances // self.seat_count

    @property
    def match_complete(self):
        return self.managed and self.completed_circles >= self.circles

    def match_info(self):
        return {'host_id': self.host_id, 'target_circles': self.circles,
                'completed_circles': self.completed_circles, 'match_complete': self.match_complete,
                'starting_score': self.starting_score,
                'seat_count': self.seat_count,
                'settings': {'circles': self.circles, 'starting_score': self.starting_score, 'seat_count': self.seat_count},
                'seat_shuffle_every_circles': SEAT_SHUFFLE_EVERY_CIRCLES,
                'seat_shuffle_pending': self.next_seats is not None,
                'next_seats': list(self.next_seats) if self.next_seats is not None else None,
                'last_seat_shuffle_after_circle': self.last_seat_shuffle_after_circle,
                'next_round_required_ids': self.next_round_required_ids,
                'next_round_ready_ids': [pid for pid in self.next_round_required_ids if pid in self.next_round_ready_ids],
                'rematch_room_id': self.rematch_room_id,
                'rematch_source_id': self.rematch_source_id,
                'rematch_required_ids': list(self.rematch_required_ids),
                'rematch_returned_ids': [pid for pid in self.rematch_required_ids if pid in self.rematch_returned_ids],
                'preparation_required_ids': self.preparation_required_ids,
                'preparation_ready_ids': [pid for pid in self.preparation_required_ids if pid in self.preparation_ready_ids]}

    @property
    def next_dealer_idx(self):
        # Each new four-circle block starts with the player in the new East seat.
        return 0 if self.next_seats is not None else self.dealer_idx

    def queue_seat_shuffle(self):
        """Queue once per four completed circles; keep the ended hand intact."""
        completed = self.completed_circles
        if (self.match_complete or self.dealer_advances == 0
                or self.dealer_advances % (self.seat_count * SEAT_SHUFFLE_EVERY_CIRCLES)
                or completed <= self.last_seat_shuffle_after_circle or self.next_seats is not None):
            return
        self.ensure_seats()
        current = tuple(self.seats)
        if len(current) != self.seat_count or not all(current):
            return
        self.next_seats = list(random.choice([order for order in permutations(current) if order != current]))
        self.last_seat_shuffle_after_circle = completed

    def to_dict(self):
        self.ensure_seats()
        return {
            'id': self.id, 'name': self.name, 'player_count': self.player_count,
            'status': self.status, 'max_players': self.seat_count,
            'kicked_player_ids': sorted(self.kicked_player_ids),
            'created_at': self.created_at.isoformat(),
            'cumulative_scores': dict(self.cumulative_scores), 'round_number': self.round_number,
            'human_players': list(self.human_players), 'occupied_count': sum(p is not None for p in self.seats),
            'seats': [{'index': i, 'player_id': pid, 'is_ai': bool(pid and pid.startswith('ai_player_')),
                       'occupied': pid is not None, 'display_name': self.display_name(pid) if pid else None}
                      for i, pid in enumerate(self.seats)],
            **self.match_info(),
        }

    def results(self):
        self.ensure_seats()
        outcomes = [_historical_outcome(hand) for hand in self.hand_results]
        # Enrich response copies for older records without rewriting their
        # stored names, seats or financial ledger.
        hands = [{**hand, 'winner_id': outcome[0], 'win_ron': outcome[1],
                  'win_discarder_id': outcome[2]}
                 for hand, outcome in zip(self.hand_results, outcomes)]
        players = []
        for index, pid in enumerate(self.seats):
            if pid is None:
                continue
            score = self.cumulative_scores.get(pid, self.starting_score)
            player_ids = {pid, *self.player_predecessors.get(pid, [])}
            players.append({'player_id': pid, 'seat_index': index, 'is_ai': pid.startswith('ai_player_'),
                            'display_name': self.display_name(pid),
                            'score': score, 'net_score': score - self.starting_score,
                            'wins': sum(winner in player_ids for winner, _, _ in outcomes),
                            'self_draw_wins': sum(winner in player_ids and ron is False
                                                  for winner, ron, _ in outcomes),
                            'discard_losses': sum(discarder in player_ids
                                                  for _, _, discarder in outcomes)})
        return {'room_id': self.id, 'name': self.name, 'status': self.status,
                'round_number': self.round_number, 'players': players,
                'hands': hands, **self.match_info()}


class RoomManager:
    def __init__(self, history_budget_bytes=None):
        self._rooms: dict[str, Room] = {}
        self.history_budget_bytes = history_budget() if history_budget_bytes is None else max(0, int(history_budget_bytes))

    def history_memory_bytes(self):
        return sum(history_size(room) for room in self._rooms.values())

    def prune_history(self):
        """Evict oldest completed matches only; unfinished matches stay intact."""
        retained = self.history_memory_bytes()
        expired = []
        candidates = sorted((room for room in self._rooms.values()
                             if room.status == 'ended' and room.match_complete),
                            key=lambda room: (room.completed_at or room.created_at, room.created_at))
        for room in candidates:
            if retained <= self.history_budget_bytes:
                break
            retained -= history_size(room)
            self._rooms.pop(room.id, None)
            expired.append(room.id)
            # A sleeping WebSocket handler may still briefly hold this Room.
            # Release the heavy data immediately, then its transport is closed.
            room.hand_results.clear()
            room.game_state = None
            room.cumulative_scores.clear()
            room.last_chip_changes.clear()
            room.status = 'expired'
        return expired

    def create_room(self, name=None, player_id=None, circles=1, starting_score=INITIAL_CHIPS, display_name=None, seat_count=MAX_PLAYERS):
        if type(circles) is not int or circles not in CIRCLE_OPTIONS:
            raise ValueError('圈数请选择 1、2、4 或 8。')
        validate_starting_score(starting_score)
        validate_seat_count(seat_count)
        if player_id is not None:
            validate_player_id(player_id)
        if display_name is not None:
            display_name = validate_display_name(display_name)
        room_id = str(uuid.uuid4())
        room = Room(id=room_id, name=name or f'Room {room_id[:8]}', circles=circles,
                    starting_score=starting_score, seat_count=seat_count, managed=player_id is not None)
        if player_id is not None:
            room.host_id = player_id
            room.human_players.append(player_id)
            room.seats[0] = player_id
            if display_name is not None:
                room.player_names[player_id] = display_name
        self._rooms[room_id] = room
        return room

    def update_player_name(self, room_id, player_id, display_name):
        room = self.require_room(room_id)
        if player_id not in room.human_players:
            raise PermissionError('只能修改自己的玩家昵称。')
        room.player_names[player_id] = validate_display_name(display_name)
        return room

    def rematch_room(self, room_id, player_id):
        """Return one shared fresh preparation room without changing old results."""
        room = self.require_room(room_id)
        if player_id not in room.next_round_required_ids:
            raise PermissionError('只有本桌真人玩家可以回到房间。')
        if room.status != 'ended' or not room.match_complete:
            raise ValueError('请先完成本场全部圈数，再回到房间重新准备。')
        if room.rematch_room_id:
            fresh = self.require_room(room.rematch_room_id)
            if player_id in fresh.kicked_player_ids or player_id not in fresh.human_players:
                raise PermissionError('你已被房主移出房间，无法重新加入本房间。')
            fresh.rematch_returned_ids.add(player_id)
            return fresh
        # This method does not await: concurrent requests in the room server
        # cannot create two rematches between checking and saving this link.
        new_id = str(uuid.uuid4())
        fresh = Room(id=new_id, name=room.name, seats=list(room.seats),
                     seat_count=room.seat_count,
                     human_players=list(room.next_round_required_ids),
                     host_id=room.host_id or player_id, circles=room.circles,
                     starting_score=room.starting_score, managed=True,
                     player_names=dict(room.player_names), rematch_source_id=room.id,
                     rematch_required_ids=list(room.next_round_required_ids),
                     rematch_returned_ids={player_id})
        self._rooms[new_id] = fresh
        room.rematch_room_id = new_id
        return fresh

    def get_room(self, room_id):
        return self._rooms.get(room_id)

    def get_rooms(self):
        return list(self._rooms.values())

    def require_room(self, room_id):
        room = self.get_room(room_id)
        if room is None:
            raise KeyError(f"Room '{room_id}' does not exist.")
        room.ensure_seats()
        return room

    def delete_room(self, room_id, player_id):
        room = self.require_room(room_id)
        if not room.host_id or player_id != room.host_id:
            raise PermissionError('只有房主可以删除房间记录。')
        if room.status not in ('waiting', 'ended'):
            raise ValueError('对局中不能删除，请等本局结束。')
        self._rooms.pop(room_id)
        room.hand_results.clear()
        room.game_state = None
        room.cumulative_scores.clear()
        room.last_chip_changes.clear()
        room.status = 'expired'

    def require_host(self, room, player_id):
        if room.managed and player_id != room.host_id:
            raise PermissionError('只有房主可以执行此操作。')

    def require_preparation(self, room, player_id):
        self.require_host(room, player_id)
        if room.status != 'waiting' or room.round_number:
            raise ValueError('只能在整场对局开始前调整房间。')

    def update_settings(self, room_id, player_id, circles=_UNSET, starting_score=_UNSET, seat_count=_UNSET):
        room = self.require_room(room_id)
        self.require_preparation(room, player_id)
        if circles is not _UNSET and (type(circles) is not int or circles not in CIRCLE_OPTIONS):
            raise ValueError('圈数请选择 1、2、4 或 8。')
        if starting_score is not _UNSET:
            validate_starting_score(starting_score)
        if seat_count is not _UNSET:
            validate_seat_count(seat_count)
            if seat_count == 3 and len(room.next_round_required_ids) > 3:
                raise ValueError('当前有四位真人玩家，请先移除一位再关闭北位。')
        if ((circles is not _UNSET and circles != room.circles)
                or (starting_score is not _UNSET and starting_score != room.starting_score)
                or (seat_count is not _UNSET and seat_count != room.seat_count)):
            room.preparation_ready_ids.clear()
        if seat_count is not _UNSET and seat_count != room.seat_count:
            if seat_count == 3:
                north = room.seats[3]
                if north is not None and not north.startswith('ai_player_'):
                    empty = next((i for i in range(3) if room.seats[i] is None), None)
                    if empty is None:
                        empty = next(i for i in range(3) if room.seats[i].startswith('ai_player_'))
                    room.seats[empty] = north
                room.seats = room.seats[:3]
            else:
                room.seats.append(None)
            room.seat_count = seat_count
        if circles is not _UNSET:
            room.circles = circles
        if starting_score is not _UNSET:
            room.starting_score = starting_score
        return room

    def set_preparation_ready(self, room_id, player_id, ready):
        room = self.require_room(room_id)
        if type(ready) is not bool:
            raise ValueError('准备状态必须是布尔值。')
        if player_id not in room.next_round_required_ids:
            raise PermissionError('只有本桌真人玩家可以设置自己的准备状态。')
        if room.status != 'waiting' or room.round_number != 0:
            raise ValueError('只能在新一场开始前准备或取消准备。')
        if player_id == room.host_id:
            raise ValueError('房主点击开始对局即可，无需单独准备。')
        if ready:
            room.preparation_ready_ids.add(player_id)
        else:
            room.preparation_ready_ids.discard(player_id)
        return room

    def add_bot(self, room_id, player_id, seat_index):
        room = self.require_room(room_id)
        self.require_preparation(room, player_id)
        if type(seat_index) is not int or seat_index not in range(room.seat_count):
            raise ValueError('无效的座位。')
        if room.seats[seat_index] is not None:
            raise ValueError('这个座位已经有人。')
        bot_number = seat_index
        while f'ai_player_{bot_number}' in room.seats:
            bot_number += 1
        room.seats[seat_index] = f'ai_player_{bot_number}'
        return room

    def remove_bot(self, room_id, player_id, seat_index):
        room = self.require_room(room_id)
        self.require_preparation(room, player_id)
        if type(seat_index) is not int or seat_index not in range(room.seat_count):
            raise ValueError('无效的座位。')
        pid = room.seats[seat_index]
        if not pid or not pid.startswith('ai_player_'):
            raise ValueError('该座位不是电脑玩家。')
        room.seats[seat_index] = None
        room.preparation_ready_ids.clear()
        return room

    def kick_player(self, room_id, player_id, target_player_id):
        room = self.require_room(room_id)
        if not room.host_id or player_id != room.host_id:
            raise PermissionError('只有房主可以执行此操作。')
        self.require_preparation(room, player_id)
        if target_player_id == room.host_id:
            raise ValueError('房主不能移除自己。')
        if target_player_id not in room.seats:
            raise ValueError('该玩家已不在房间中。')
        room.seats[room.seats.index(target_player_id)] = None
        if target_player_id in room.human_players:
            room.human_players.remove(target_player_id)
            room.kicked_player_ids.add(target_player_id)
        room.player_controls.pop(target_player_id, None)
        room.player_names.pop(target_player_id, None)
        room.rematch_required_ids = [pid for pid in room.rematch_required_ids if pid != target_player_id]
        room.rematch_returned_ids.discard(target_player_id)
        room.preparation_ready_ids.clear()
        return room

    def join_room(self, room_id, player_id, display_name=None):
        validate_player_id(player_id)
        if display_name is not None:
            display_name = validate_display_name(display_name)
        room = self.require_room(room_id)
        if player_id in room.kicked_player_ids:
            raise PermissionError('你已被房主移出房间，无法重新加入本房间。')
        if player_id in room.human_players:
            if display_name is not None:
                room.player_names[player_id] = display_name
            if player_id in room.rematch_required_ids:
                room.rematch_returned_ids.add(player_id)
            return room, False
        if room.match_complete:
            raise ValueError('本场已经结束，可以查看战绩或创建新房间。')
        redirected = False
        if room.managed and room.status != 'waiting':
            raise ValueError('对局已开始，请等待下一场。')
        if room.is_full:
            if room.managed:
                raise ValueError('房间已满，请房主移除一个电脑座位后再加入。')
            room = self.create_room()
            redirected = True
        seat = next((i for i, pid in enumerate(room.seats) if pid is None), None)
        if seat is None:
            seat = next((i for i, pid in enumerate(room.seats) if pid and pid.startswith('ai_player_')), None)
        if seat is None:
            raise ValueError('房间已满。')
        room.seats[seat] = player_id
        room.human_players.append(player_id)
        if display_name is not None:
            room.player_names[player_id] = display_name
        if room.host_id is None:
            room.host_id = player_id
        return room, redirected

    def remove_player(self, room_id, player_id):
        room = self.get_room(room_id)
        if not room or player_id not in room.human_players:
            return
        if room.status == 'waiting':
            room.ensure_seats()
            room.human_players.remove(player_id)
            room.preparation_ready_ids.discard(player_id)
            room.seats = [None if pid == player_id else pid for pid in room.seats]
            if room.host_id == player_id:
                room.host_id = next(iter(room.human_players), None)
            room.preparation_ready_ids.intersection_update(room.preparation_required_ids)

    def ready_next_round(self, room_id, player_id, round_number):
        """Record one player's consent and atomically start when everyone agrees."""
        room = self.require_room(room_id)
        if type(round_number) is not int or round_number != room.round_number:
            raise ValueError('这局已经变化，请按当前结算确认继续。')
        if room.status != 'ended' or room.game_state is None:
            raise ValueError('本局尚未结束。')
        if room.match_complete:
            raise ValueError('设置的圈数已完成，请查看战绩或创建新房间。')
        if player_id not in room.next_round_required_ids:
            raise PermissionError('只有本桌真人玩家可以确认继续。')
        room.next_round_ready_ids.add(player_id)
        if all(pid in room.next_round_ready_ids for pid in room.next_round_required_ids):
            return self.start_game(room_id, player_id)
        return None

    def start_game(self, room_id, player_id=None):
        room = self.require_room(room_id)
        if room.match_complete:
            raise ValueError('设置的圈数已完成，请查看战绩或创建新房间。')
        if room.status not in ('waiting', 'ended'):
            raise ValueError(f"Room '{room_id}' is not in waiting status (status={room.status}).")
        if room.status == 'ended':
            required = room.next_round_required_ids
            if required and player_id not in required:
                raise PermissionError('只有本桌真人玩家可以确认继续。')
            if not all(pid in room.next_round_ready_ids for pid in required):
                raise ValueError('请等待所有真人玩家确认继续下一局。')
        else:
            self.require_host(room, player_id)
            if any(pid not in room.rematch_returned_ids for pid in room.rematch_required_ids):
                raise ValueError('请等待上一场所有真人玩家回到房间后再开始。')
            if any(pid not in room.preparation_ready_ids for pid in room.preparation_required_ids):
                raise ValueError('请等待其他真人玩家全部准备后再开始。')
        if room.managed and not all(room.seats):
            raise ValueError(f'请邀请好友或添加电脑，将 {room.seat_count} 个座位补齐后开始。')
        if room.next_seats is not None:
            room.seats = list(room.next_seats)
            room.next_seats = None
            room.dealer_idx = 0
        # Old clients without a host retain their auto-fill behavior.
        player_ids = [pid or f'ai_player_{i}' for i, pid in enumerate(room.seats)]
        if room.managed and room.status == 'waiting' and room.round_number == 0:
            # Preparation seats only reserve places. A new match draws the actual
            # seating order, with its new East seat dealing the first hand.
            original = tuple(player_ids)
            player_ids = list(random.choice([order for order in permutations(original) if order != original]))
            room.dealer_idx = 0
        gs = GameState(room_id, player_ids, room.dealer_idx, room.round_wind_idx)
        for i, pid in enumerate(player_ids):
            gs.players[i].is_ai = pid.startswith('ai_player_')
            for name, value in room.controls_for(pid).items():
                setattr(gs.players[i], name, value)
        gs.deal_initial_tiles()
        room.seats = player_ids
        room.game_state = gs
        room.status = 'playing'
        room.round_number += 1
        room.next_round_ready_ids.clear()
        room.preparation_ready_ids.clear()
        for pid in player_ids:
            room.cumulative_scores.setdefault(pid, room.starting_score)
        return gs
