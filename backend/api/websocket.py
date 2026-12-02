"""
websocket.py - WebSocket endpoint for real-time Mahjong gameplay.

Endpoint:
  WS /ws/{room_id}/{player_id}

Client → Server messages:
  {"type": "discard",    "tile": "<TILE>"}
  {"type": "pung"}
  {"type": "chow",       "tiles": ["<T1>", "<T2>"]}
  {"type": "kong",       "tile": "<TILE>"}   # tile for self-kong; omit for claimed kong
  {"type": "win"}
  {"type": "skip"}
  {"type": "ready"}          # pre-draw declaration
  {"type": "draw"}           # decline declaration and draw
  {"type": "lay_egg", "kind": "wind", "tiles": ["EAST", "SOUTH", "WEST"]}
  {"type": "finish_eggs"}
  {"type": "supplement_egg", "egg_index": 0, "tile": "NORTH"}
  {"type": "start_game"}

Server → Client messages:
  {"type": "game_state",     "state": {...}}
  {"type": "action_required","player_idx": N, "actions": [...]}
  {"type": "claim_window",   "tile": "<TILE>", "actions": [...]}
  {"type": "game_over",      "winner_idx": N, "winner_id": "...", "scores": {...}}
  {"type": "error",          "message": "..."}
  {"type": "room_update",    "rooms": [...]}
"""

from __future__ import annotations

import asyncio
import logging
import random
from datetime import datetime
from time import monotonic
from typing import Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from game.game_state import GameState
from game.changchun import win_payments
from game.settlement import build_settlement
from game.ai_player import AIPlayer
from game.room_manager import Room
# Import the singleton room_manager from routes
from api.routes import room_manager

logger = logging.getLogger(__name__)

router = APIRouter()

# ---------------------------------------------------------------------------
# Connection registry
# {room_id: {player_id: WebSocket}}
# ---------------------------------------------------------------------------
_connections: dict[str, dict[str, WebSocket]] = {}

# Tracks rooms that currently have a running _handle_claim_window coroutine.
# Used by the skip handler to avoid starting a duplicate handler.
_claim_window_active: set[str] = set()

# Shared AI instance (stateless heuristics; safe to reuse)
_ai = AIPlayer()

# Claim-window timeout in seconds (shown as countdown in the UI)
CLAIM_TIMEOUT = 30.0

# One driver per room prevents overlapping automatic draws.
_turn_drivers: set[str] = set()
_turn_resume_requested: set[str] = set()

# AI action delay range (seconds) – makes AI feel natural
AI_DELAY_MIN = 0.2
AI_DELAY_MAX = 0.6

# Seconds to wait after a disconnect before handing the seat to AI.
# During this window the player can reconnect and resume control.
AI_TAKEOVER_GRACE = 20.0

# Pending AI-takeover tasks keyed by "{room_id}:{player_id}".
_ai_takeover_tasks: dict[str, asyncio.Task] = {}


# ---------------------------------------------------------------------------
# Grace-period AI takeover
# ---------------------------------------------------------------------------

async def _delayed_ai_takeover(room_id: str, player_id: str) -> None:
    """Wait AI_TAKEOVER_GRACE seconds, then take over the seat with AI.

    If the player reconnects before the timer fires the task is cancelled and
    this function never reaches the takeover logic.
    """
    await asyncio.sleep(AI_TAKEOVER_GRACE)

    key = f"{room_id}:{player_id}"
    _ai_takeover_tasks.pop(key, None)

    # Abort if the player has already reconnected.
    if player_id in _connections.get(room_id, {}):
        return

    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None or room.status != "playing":
        return

    gs = room.game_state
    pidx = _player_index(gs, player_id)
    if pidx is None:
        return

    gs.players[pidx].is_ai = True
    logger.info(
        "Player %s grace period expired; seat %d handed to AI",
        player_id, pidx,
    )
    if gs.phase != "ended":
        asyncio.create_task(_run_ai_turn(room_id))

    await _broadcast_room_update()


# ---------------------------------------------------------------------------
# Helper: send / broadcast utilities
# ---------------------------------------------------------------------------

async def _send(ws: WebSocket, payload: dict) -> None:
    """Send a JSON payload to a single WebSocket, ignoring closed connections."""
    try:
        await ws.send_json(payload)
    except Exception:
        pass  # Connection may already be closed


async def _close_player_connection(room_id, player_id, payload):
    connections = _connections.get(room_id, {})
    ws = connections.pop(player_id, None)
    if not connections:
        _connections.pop(room_id, None)
    task = _ai_takeover_tasks.pop(f'{room_id}:{player_id}', None)
    if task is not None:
        task.cancel()
    if ws is not None:
        await _send(ws, payload)
        try:
            await ws.close(code=1008)
        except Exception:
            pass


async def _kick_connection(room_id, player_id):
    await _close_player_connection(room_id, player_id,
                                   {'type': 'kicked', 'message': '你已被房主移出房间。'})


async def _prune_completed_history():
    prune = getattr(room_manager, 'prune_history', None)
    expired = prune() if prune is not None else []
    for room_id in expired:
        await _close_room_connections(room_id, '本场战绩已按内存上限清理。')
    return expired


async def _close_room_connections(room_id, message):
    for player_id in list(_connections.get(room_id, {})):
        await _close_player_connection(room_id, player_id,
                                      {'type': 'history_expired', 'message': message})
    for key in list(_ai_takeover_tasks):
        if key.startswith(f'{room_id}:'):
            _ai_takeover_tasks.pop(key).cancel()
    _claim_window_active.discard(room_id)
    _turn_drivers.discard(room_id)
    _turn_resume_requested.discard(room_id)


async def _broadcast(room_id: str, payload: dict, exclude: Optional[str] = None) -> None:
    """Broadcast a payload to all connected players in a room."""
    room_conns = _connections.get(room_id, {})
    for pid, ws in list(room_conns.items()):
        if pid == exclude:
            continue
        await _send(ws, payload)


def _display_scores(room):
    """Include earned egg/kong payments during play, without settling twice."""
    scores = dict(room.cumulative_scores)
    if room.game_state is not None and room.status != "ended":
        for pid, delta in room.game_state.kong_chip_transfers.items():
            scores[pid] = scores.get(pid, room.starting_score) + delta
    return scores


def _state_for_player(room, player_idx):
    state = room.game_state.to_dict(viewing_player_idx=player_idx)
    for player in state['players']:
        player['display_name'] = room.display_name(player['id'])
    state['cumulative_scores'] = _display_scores(room)
    state['round_number'] = room.round_number
    state.update(room.match_info())
    return state


async def _broadcast_game_state(room_id: str) -> None:
    """
    Send each connected player their personalised view of the game state.
    Other players' hands are hidden.
    """
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return

    gs = room.game_state
    room_conns = _connections.get(room_id, {})

    for pid, ws in list(room_conns.items()):
        player_idx = _player_index(gs, pid)
        state_dict = _state_for_player(room, player_idx)
        await _send(ws, {"type": "game_state", "state": state_dict})


async def _broadcast_room_update() -> None:
    """Notify all connected clients in every room about room list changes."""
    await _prune_completed_history()
    rooms_payload = [r.to_dict() for r in room_manager.get_rooms()]
    for room_id, room_conns in list(_connections.items()):
        for ws in list(room_conns.values()):
            await _send(ws, {"type": "room_update", "rooms": rooms_payload})


async def _send_action_required(room_id: str, player_idx: int) -> None:
    """Tell the current player what actions are available to them."""
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return

    gs = room.game_state
    player = gs.players[player_idx]
    actions = [] if player.auto_play else gs.get_available_actions(player_idx)
    ready_available = not player.auto_play and gs.can_declare_ready(player_idx)

    ws = _connections.get(room_id, {}).get(player.id)
    if ws:
        msg: dict = {
            "type": "action_required",
            "player_idx": player_idx,
            "actions": actions,
            "egg_options": gs.egg_options(player_idx) if not player.auto_play else [],
            "kong_options": gs.kong_options(player_idx) if not player.auto_play else [],
            "supplement_options": gs.supplement_options(player_idx) if not player.auto_play else [],
            "ready_discards": [],
            "ready_available": ready_available,
            "ready_waits": gs._waits(player_idx) if ready_available else [],
            "listening_waits": gs.listening_waits(player_idx),
            "hand_requirements": gs.hand_requirements(player_idx),
            "discard_waits": gs.discard_waits(player_idx),
            "possible_remaining_counts": gs.possible_remaining_counts(player_idx),
            "pending_bao_win": gs.pending_bao_win_for(player_idx),
        }
        # Include the most recently drawn tile so the frontend can pre-select it.
        if gs.last_drawn_tile and "discard" in actions:
            msg["drawn_tile"] = gs.last_drawn_tile
        await _send(ws, msg)


async def _send_claim_window(room_id: str, tile: str) -> None:
    """
    Send a claim_window message to every non-discarder in the room,
    listing the actions available to each individual player.
    """
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return

    gs = room.game_state
    generation = gs.claim_generation

    def current_window():
        return (room.game_state is gs and gs.phase == 'claiming'
                and gs.claim_generation == generation and gs.last_discard == tile)

    discarder_idx = gs.last_discard_player

    for i, player in enumerate(gs.players):
        # Sending to one slow connection can yield while a higher-priority
        # response closes this window. Never pair its old tile with a new token.
        if not current_window():
            break
        if i == discarder_idx or player.auto_play:
            continue
        actions = gs.get_available_actions(i)
        # A skip-only recipient is handled automatically, without a pass prompt.
        if not any(action in ('win', 'pung', 'kong', 'chow') for action in actions):
            continue
        ws = _connections.get(room_id, {}).get(player.id)
        if ws:
            await _send(ws, {
                "type": "claim_window",
                "tile": tile,
                "actions": actions,
                "timeout": max(0, CLAIM_TIMEOUT - (monotonic() - gs.claim_opened_at)),
                "claim_generation": generation,
                "claim_type": gs.to_dict(i)['claim_type'],
            })


# ---------------------------------------------------------------------------
# Helper: look up player index by player_id
# ---------------------------------------------------------------------------

def _player_index(gs: GameState, player_id: str) -> Optional[int]:
    for i, p in enumerate(gs.players):
        if p.id == player_id:
            return i
    return None


def _transfer_ai_seat(room: Room, idx: int, player_id: str) -> None:
    """Keep the seat's earned balance when a human takes over an AI player."""
    gs = room.game_state
    player = gs.players[idx]
    old_id = player.id
    room.cumulative_scores[player_id] = room.cumulative_scores.pop(old_id, room.starting_score)
    room.player_predecessors[player_id] = [old_id, *room.player_predecessors.pop(old_id, [])]
    if old_id in gs.kong_chip_transfers:
        gs.kong_chip_transfers[player_id] = gs.kong_chip_transfers.pop(old_id)
    if old_id in room.last_chip_changes:
        room.last_chip_changes[player_id] = room.last_chip_changes.pop(old_id)
    player.id = player_id
    player.is_ai = False
    room.ensure_seats()
    room.seats[idx] = player_id
    if room.next_seats is not None:
        room.next_seats = [player_id if pid == old_id else pid for pid in room.next_seats]


# ---------------------------------------------------------------------------
# AI automation
# ---------------------------------------------------------------------------

async def _continue_game(room_id: str) -> None:
    """Schedule the one owner appropriate to the current game phase."""
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return
    if room.game_state.phase == "ended":
        await _handle_game_over(room_id)
    elif room_id not in _claim_window_active:
        if room.game_state.phase == "claiming":
            asyncio.create_task(_handle_claim_window(room_id))
        else:
            asyncio.create_task(_run_ai_turn(room_id))


async def _run_ai_turn(room_id: str) -> None:
    if room_id in _turn_drivers:
        _turn_resume_requested.add(room_id)
        return
    _turn_drivers.add(room_id)
    try:
        await _drive_turns(room_id)
    finally:
        _turn_drivers.discard(room_id)
        if room_id in _turn_resume_requested:
            _turn_resume_requested.discard(room_id)
            asyncio.create_task(_continue_game(room_id))


async def _drive_turns(room_id: str) -> None:
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return
    gs = room.game_state
    while room.game_state is gs:
        if gs.phase == "ended":
            await _handle_game_over(room_id)
            return
        if gs.phase == "claiming":
            await _continue_game(room_id)
            return
        if gs.phase not in ("drawing", "discarding", "winning"):
            return
        idx = gs.current_turn
        player = gs.players[idx]
        actions = gs.get_available_actions(idx)
        # Once a human sees the confirm-only bao prompt, a disconnect/takeover
        # must not silently accept it before they can reconnect and click win.
        if gs.phase == "winning" and gs.pending_bao_win.get('require_confirmation') and not player.auto_play:
            await _send_action_required(room_id, idx)
            return
        if not player.automated:
            if gs.phase == "drawing" and not {"lay_egg", "ready"}.intersection(actions):
                gs.draw_tile(idx)
                await _broadcast_game_state(room_id)
                # Tail draws and tong-bao may advance or end without a discard.
                if gs.phase != "discarding":
                    continue
            await _send_action_required(room_id, gs.current_turn)
            return

        phase = gs.phase
        await asyncio.sleep(random.uniform(AI_DELAY_MIN, AI_DELAY_MAX))
        if room.game_state is not gs:
            return
        if gs.phase != phase or gs.current_turn != idx or not player.automated:
            continue
        actions = gs.get_available_actions(idx)
        if "win" in actions:
            gs.declare_win(idx)
        elif "lay_egg" in actions:
            choice = gs.egg_options(idx)[0]
            gs.lay_egg(idx, choice["kind"], choice["tiles"])
        elif phase == "drawing":
            if "ready" in actions:
                gs.declare_ready(idx)
            else:
                if "finish_eggs" in actions:
                    gs.finish_eggs(idx)
                gs.draw_tile(idx)
        elif "supplement_egg" in actions:
            choice = gs.supplement_options(idx)[0]
            gs.supplement_egg(idx, choice["egg_index"], choice["tile"])
        else:
            made_kong = False
            if "kong" in actions:
                for tile in gs.kong_options(idx):
                    try:
                        gs.claim_kong(idx, tile)
                        made_kong = True
                        break
                    except ValueError:
                        continue
            if not made_kong:
                tile = gs.last_drawn_tile if player.declared_ready else _ai.choose_discard(player.hand_without_bonus(), player.melds, player.eggs)
                gs.discard_tile(idx, tile)
        await _broadcast_game_state(room_id)


def _resolve_automatic_claim(gs, idx):
    """Apply current preferences to an outstanding response, without a new timer."""
    if gs.phase != 'claiming' or idx not in gs._pending_claims or idx in gs._skipped_claims:
        return
    player = gs.players[idx]
    available = gs.get_available_actions(idx)
    if set(available) <= {'skip'}:
        gs.skip_claim(idx)
        return
    if not player.automated:
        return
    tile = gs.last_discard
    if 'win' in available:
        gs.declare_win(idx)
    elif 'kong' in available and _ai.decide_claim(player.hand_without_bonus(), player.melds, tile, 'kong'):
        gs.claim_kong(idx, tile)
    elif 'pung' in available and _ai.decide_claim(player.hand_without_bonus(), player.melds, tile, 'pung'):
        gs.claim_pung(idx)
    elif 'chow' in available and _ai.decide_claim(player.hand_without_bonus(), player.melds, tile, 'chow'):
        from game.hand import can_chow
        tiles = list(can_chow(player.hand_without_bonus(), tile)[0])
        tiles.remove(tile)
        gs.claim_chow(idx, tiles)
    else:
        gs.skip_claim(idx)


async def _handle_claim_window(room_id: str) -> None:
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None or room_id in _claim_window_active:
        return
    gs = room.game_state
    if gs.phase != "claiming":
        return
    generation = gs.claim_generation

    def current_window():
        return room.game_state is gs and gs.phase == "claiming" and gs.claim_generation == generation

    _claim_window_active.add(room_id)
    try:
        tile = gs.last_discard
        # Players without a legal response do not need to wait out a timer.
        for idx, player in enumerate(gs.players):
            if not current_window():
                break
            if idx in gs._pending_claims and idx not in gs._skipped_claims:
                if set(gs.get_available_actions(idx)) <= {"skip"}:
                    gs.skip_claim(idx)
        if current_window():
            await _send_claim_window(room_id, tile)
        for idx, player in enumerate(gs.players):
            if not current_window():
                break
            _resolve_automatic_claim(gs, idx)
        # All eligible winners may respond; the state chooses nearest-seat priority.
        deadline = gs.claim_opened_at + CLAIM_TIMEOUT
        while current_window() and monotonic() < deadline:
            for idx in list(gs._pending_claims - gs._skipped_claims):
                if not current_window():
                    break
                _resolve_automatic_claim(gs, idx)
            if current_window():
                await asyncio.sleep(0.05)
        if current_window():
            for idx in list(gs._pending_claims):
                if not current_window():
                    break
                if idx not in gs._skipped_claims:
                    gs.skip_claim(idx)
    finally:
        _claim_window_active.discard(room_id)
    if room_manager.get_room(room_id) is room:
        if room.game_state is gs:
            await _broadcast_game_state(room_id)
        # A new hand/window may have arrived while this owner still held the
        # room flag. Release it and resume the current game, not only the old gs.
        await _continue_game(room_id)


def _winning_detail(gs: GameState) -> dict:
    """Completed-hand details used by both the live and reconnect result view."""
    winner = next((player for player in gs.players if player.id == gs.winner), None)
    discarder_idx = gs.win_discarder_idx
    return {
        "treasure": gs.treasure.view_for(gs.phase == 'ended'),
        "han_breakdown": [dict(item) for item in gs.han_breakdown],
        "han_total": gs.han_total,
        "win_discarder_idx": discarder_idx,
        "win_discarder_id": gs.players[discarder_idx].id if discarder_idx is not None else None,
        "winner_hand": list(winner.hand) if winner else [],
        "winner_melds": [list(meld) for meld in winner.melds] if winner else [],
        "winner_meld_sources": [dict(source) if source else None for source in winner.meld_sources] if winner else [],
        "winner_eggs": [{"kind": egg["kind"], "tiles": list(egg["tiles"])} for egg in winner.eggs] if winner else [],
        "scoring_hand": list(gs.scoring_hand) if gs.scoring_hand is not None else None,
    }


async def _handle_game_over(room_id: str) -> None:
    """Broadcast game_over, settle chips, and update room status."""
    room = room_manager.get_room(room_id)
    if room is None or room.game_state is None:
        return

    # Idempotency guard: when a human wins in a claim window, both the win
    # handler and _handle_claim_window detect phase=="ended" and call this
    # function.  The first call must complete chip settlement and broadcast;
    # the second call must be a no-op to avoid double-settling chips.
    if room.status == "ended":
        return

    gs = room.game_state
    room.status = "ended"

    winner_id = gs.winner
    winner_idx = None
    scores = {}
    for i, p in enumerate(gs.players):
        scores[p.id] = p.score
        if p.id == winner_id:
            winner_idx = i

    # ----------------------------------------------------------------
    # Dealer rotation
    # ----------------------------------------------------------------
    # Dealer (庄家) keeps their seat if they win; otherwise passes to the
    # next seat clockwise.  A draw (no winner) also advances the dealer.
    if winner_idx is not None and winner_idx == gs.dealer_idx:
        pass  # dealer wins — 连庄, no rotation
    else:
        room.dealer_idx = (gs.dealer_idx + 1) % len(gs.players)  # 换庄
        room.dealer_advances += 1
        # Each occupied seat deals once to complete a circle.
        if room.dealer_advances % len(gs.players) == 0:
            room.round_wind_idx = (room.round_wind_idx + 1) % 4
        room.queue_seat_shuffle()

    # Egg, kong and four-wind payments survive draws and are settled once.
    pre_scores = {p.id: room.cumulative_scores.get(p.id, room.starting_score) for p in gs.players}
    for pid, delta in gs.kong_chip_transfers.items():
        room.cumulative_scores[pid] = room.cumulative_scores.get(pid, room.starting_score) + delta

    ready = None
    if winner_idx is not None and gs.han_total > 0:
        discarder = gs.win_discarder_idx if gs.win_ron else None
        # Liability depends on the actual legal waiting hand, not the optional ready declaration.
        ready = bool(gs._waits(discarder)) if discarder is not None else None
        deltas = win_payments(winner_idx, gs.dealer_idx, gs.han_total, discarder, ready,
                              win_type=gs.win_type, player_count=len(gs.players))
        for idx, delta in enumerate(deltas):
            pid = gs.players[idx].id
            room.cumulative_scores[pid] = room.cumulative_scores.get(pid, room.starting_score) + delta

    # Compute and persist per-player chip changes for this round.
    room.last_chip_changes = {
        pid: room.cumulative_scores.get(pid, room.starting_score) - pre_scores.get(pid, room.starting_score)
        for pid in pre_scores
    }

    settlement = build_settlement(gs, room.last_chip_changes, ready)
    room.ensure_seats()
    room.hand_results.append({
        "settlement": settlement,
        **_winning_detail(gs),
        "round_number": room.round_number,
        "winner_id": winner_id,
        "winner_name": room.display_name(winner_id) if winner_id else None,
        "winner_idx": winner_idx,
        "win_type": gs.win_type if winner_id else "流局",
        "win_ron": gs.win_ron if winner_id else None,
        "chip_changes": dict(room.last_chip_changes),
        "scores_after": dict(room.cumulative_scores),
        "side_payments": dict(gs.kong_chip_transfers),
        "seats": [
            {"seat_index": idx, "player_id": p.id, "is_ai": p.id.startswith("ai_player_"),
             "display_name": room.display_name(p.id),
             "score": room.cumulative_scores.get(p.id, room.starting_score),
             "delta": room.last_chip_changes.get(p.id, 0),
             "side_payment": gs.kong_chip_transfers.get(p.id, 0)}
            for idx, p in enumerate(gs.players)
        ],
    })
    if room.match_complete:
        room.completed_at = datetime.utcnow()

    payload = {
        "type": "game_over",
        "settlement": settlement,
        **_winning_detail(gs),
        **room.match_info(),
        "winner_idx": winner_idx,
        "winner_id": winner_id,
        "winner_name": room.display_name(winner_id) if winner_id else None,
        "scores": scores,
        "cumulative_scores": dict(room.cumulative_scores),
        "chip_changes": dict(room.last_chip_changes),
        "round_number": room.round_number,
        "han_breakdown": gs.han_breakdown if gs else [],
        "han_total": gs.han_total if gs else 0,
        "winning_tile": gs.winning_tile if gs else None,
        "win_type": gs.win_type,
        "win_ron": gs.win_ron,                 # True=荣和, False=自摸, None=流局
        "dealer_idx": gs.dealer_idx,          # current round's dealer (for display)
        "next_dealer_idx": room.next_dealer_idx,
    }
    await _broadcast(room_id, payload)
    await _broadcast_room_update()


# ---------------------------------------------------------------------------
# WebSocket endpoint
# ---------------------------------------------------------------------------

@router.websocket("/ws/{room_id}/{player_id}")
async def websocket_endpoint(ws: WebSocket, room_id: str, player_id: str):
    await ws.accept()

    room = room_manager.get_room(room_id)
    if room is None:
        await _send(ws, {'type': 'history_expired', 'message': '房间已不存在或已在服务器重启后清空，请返回大厅。'})
        await ws.close(code=1008)
        return
    if room and player_id in getattr(room, 'kicked_player_ids', ()):
        await _send(ws, {'type': 'kicked', 'message': '你已被房主移出房间。'})
        await ws.close(code=1008)
        return

    # Register connection
    if room_id not in _connections:
        _connections[room_id] = {}
    _connections[room_id][player_id] = ws

    logger.info("WS connected: room=%s player=%s", room_id, player_id)

    # Send current game state if a game is already running
    room = room_manager.get_room(room_id)
    if room and room.game_state is None and room.status == 'ended' and room.match_complete:
        # Archived match histories have results but no reconstructed tile wall.
        # Send an explicit destination instead of leaving an old table blank.
        await _send(ws, {"type": "match_archived", "room_id": room.id})
    if room and room.game_state:
        gs = room.game_state
        player_idx = _player_index(gs, player_id)

        # Cancel any pending AI-takeover grace-period timer for this player.
        key = f"{room_id}:{player_id}"
        pending_task = _ai_takeover_tasks.pop(key, None)
        if pending_task is not None:
            pending_task.cancel()
            logger.info(
                "Player %s reconnected within grace period; AI takeover cancelled for seat %d",
                player_id, player_idx,
            )

        # Restore human control when a player reconnects after disconnect.
        # The grace period may have expired and is_ai been set to True already;
        # restore it here regardless so the human can always take back their seat.
        if player_idx is not None and not player_id.startswith("ai_player_"):
            if gs.players[player_idx].is_ai:
                gs.players[player_idx].is_ai = False
                logger.info(
                    "Player %s reconnected; seat %d restored to human control",
                    player_id, player_idx,
                )

        # New human player joining a game already in progress: assign them to
        # an available AI seat so they can actually play instead of spectating.
        # This allows multiple human players to join at different times —
        # each takes over the next available AI-controlled seat.
        if player_idx is None and not room.managed and not player_id.startswith("ai_player_") and room.status == "playing":
            for i, p in enumerate(gs.players):
                if p.is_ai and p.id.startswith("ai_player_"):
                    _transfer_ai_seat(room, i, player_id)
                    player_idx = i
                    if player_id not in room.human_players:
                        room.human_players.append(player_id)
                    logger.info(
                        "Player %s joined in-progress game; took over AI seat %d",
                        player_id, i,
                    )
                    break

        state_dict = _state_for_player(room, player_idx)
        await _send(ws, {"type": "game_state", "state": state_dict})

        if gs.phase == "ended":
            # Re-send the game_over payload so the reconnecting player sees the
            # results modal and current continue votes. Reconnecting never
            # counts as consent; is_reconnect only suppresses repeated sounds.
            winner_id = gs.winner
            winner_idx = _player_index(gs, winner_id) if winner_id else None
            scores = {p.id: p.score for p in gs.players}
            await _send(ws, {
                "type": "game_over",
                **_winning_detail(gs),
                **room.match_info(),
                "winner_idx": winner_idx,
                "winner_id": winner_id,
                "winner_name": (room.hand_results[-1].get("winner_name") if room.hand_results
                                else room.display_name(winner_id) if winner_id else None),
                "scores": scores,
                "cumulative_scores": dict(room.cumulative_scores),
                "chip_changes": dict(room.last_chip_changes),
                "round_number": room.round_number,
                "han_breakdown": gs.han_breakdown,
                "han_total": gs.han_total,
                "winning_tile": gs.winning_tile,
                "win_type": gs.win_type,
                "win_ron": gs.win_ron,
                "dealer_idx": gs.dealer_idx,
                "next_dealer_idx": room.next_dealer_idx,
                "is_reconnect": True,
                "settlement": room.hand_results[-1].get("settlement") if room.hand_results else None,
            })

        if gs.phase != "ended":
            if gs.current_turn is not None:
                current = gs.players[gs.current_turn]
                if current.id == player_id:
                    # If reconnecting mid-draw, auto-draw before prompting
                    if gs.phase == "drawing" or current.auto_play:
                        asyncio.create_task(_run_ai_turn(room_id))
                    else:
                        await _send_action_required(room_id, gs.current_turn)
                elif gs.phase == "claiming":
                    if player_idx is not None and player_idx in gs._pending_claims and not gs.players[player_idx].auto_play:
                        actions = gs.get_available_actions(player_idx)
                        if any(action in ('win', 'pung', 'kong', 'chow') for action in actions):
                            await _send(ws, {
                                "type": "claim_window",
                                "tile": gs.last_discard,
                                "actions": actions,
                                "timeout": max(0, CLAIM_TIMEOUT - (monotonic() - gs.claim_opened_at)),
                                "claim_generation": gs.claim_generation,
                                "claim_type": gs.to_dict(player_idx)['claim_type'],
                            })

    await _broadcast_room_update()

    # Do not keep a completed room or its wall alive while waiting on a socket.
    # Each message resolves the current room from the manager again.
    room = gs = state_dict = current = p = None

    try:
        while True:
            data = await ws.receive_json()
            # A reconnect replaces the old transport. Stale sockets cannot act.
            if _connections.get(room_id, {}).get(player_id) is not ws:
                break
            await _handle_message(room_id, player_id, ws, data)
    except WebSocketDisconnect:
        logger.info("WS disconnected: room=%s player=%s", room_id, player_id)
    except Exception as e:
        logger.exception("WS error: room=%s player=%s error=%s", room_id, player_id, e)
    finally:
        # Closing an old transport must not unregister or hand off its replacement.
        if _connections.get(room_id, {}).get(player_id) is not ws:
            return
        # Unregister
        if room_id in _connections:
            _connections[room_id].pop(player_id, None)
            if not _connections[room_id]:
                del _connections[room_id]

        # If game in progress, start a grace-period timer before handing the
        # seat to AI.  If the player reconnects within AI_TAKEOVER_GRACE
        # seconds the task is cancelled and they resume human control.
        room = room_manager.get_room(room_id)
        if room and room.game_state and room.status == "playing":
            gs = room.game_state
            pidx = _player_index(gs, player_id)
            if pidx is not None and not player_id.startswith("ai_player_"):
                key = f"{room_id}:{player_id}"
                task = asyncio.create_task(_delayed_ai_takeover(room_id, player_id))
                _ai_takeover_tasks[key] = task
                logger.info(
                    "Player %s disconnected; AI takeover grace period started for seat %d",
                    player_id, pidx,
                )

        await _broadcast_room_update()


# ---------------------------------------------------------------------------
# Message dispatcher
# ---------------------------------------------------------------------------

async def _handle_message(
    room_id: str, player_id: str, ws: WebSocket, data: dict
) -> None:
    if not isinstance(data, dict):
        await _send(ws, {"type": "error", "message": "Expected a JSON object"})
        return
    msg_type = data.get("type")

    room = room_manager.get_room(room_id)
    if room is None:
        await _send(ws, {"type": "error", "message": "Room not found."})
        return
    if player_id in getattr(room, 'kicked_player_ids', ()):
        await _send(ws, {'type': 'kicked', 'message': '你已被房主移出房间。'})
        return

    if msg_type == 'set_player_controls':
        try:
            controls = room.set_player_controls(player_id, {key: value for key, value in data.items() if key != 'type'})
        except (ValueError, PermissionError) as error:
            await _send(ws, {'type': 'error', 'message': str(error)})
            return
        await _send(ws, {'type': 'player_controls', 'controls': controls})
        gs = room.game_state
        if gs and room.status == 'playing':
            idx = _player_index(gs, player_id)
            if idx is not None:
                _resolve_automatic_claim(gs, idx)
            await _broadcast_game_state(room_id)
            if gs.phase == 'claiming':
                await _send_claim_window(room_id, gs.last_discard)
            await _continue_game(room_id)
        elif gs:
            await _broadcast_game_state(room_id)
        return

    # ---- start_game -------------------------------------------------------
    if msg_type == "start_game":
        if room.status != "waiting":
            await _send(ws, {"type": "error", "message": "Game already started."})
            return
        try:
            room_manager.start_game(room_id, player_id=player_id)
        except Exception as e:
            await _send(ws, {"type": "error", "message": str(e)})
            return

        await _broadcast_game_state(room_id)
        await _broadcast_room_update()

        gs = room.game_state
        # If the current player (dealer) is AI, kick off AI turns
        if gs.players[gs.current_turn].automated:
            asyncio.create_task(_run_ai_turn(room_id))
        else:
            await _send_action_required(room_id, gs.current_turn)
        return

    # ---- restart_game -----------------------------------------------------
    if msg_type == "restart_game":
        async with room.next_round_lock:
            try:
                gs = room_manager.ready_next_round(room_id, player_id, data.get("round_number"))
            except (KeyError, ValueError, PermissionError) as e:
                await _send(ws, {"type": "error", "message": str(e)})
                return

            if gs is None:
                await _broadcast_game_state(room_id)
                await _broadcast(room_id, {"type": "next_round_ready", "round_number": room.round_number,
                                           **room.match_info()})
                return

            # Mark human players who are currently offline as AI-controlled so the
            # game does not stall waiting for disconnected players to act.  When an
            # offline player reconnects the existing reconnect logic automatically
            # restores them to human control and they can take over their seat.
            gs = room.game_state
            room_conns = _connections.get(room_id, {})
            for i, player in enumerate(gs.players):
                if not player.id.startswith("ai_player_") and player.id not in room_conns:
                    player.is_ai = True
                    logger.info(
                        "Player %s is offline at restart; seat %d marked AI-controlled",
                        player.id, i,
                    )

            await _broadcast_game_state(room_id)
            await _broadcast_room_update()

            if gs.players[gs.current_turn].automated:
                asyncio.create_task(_run_ai_turn(room_id))
            else:
                await _send_action_required(room_id, gs.current_turn)
            return

    # All subsequent messages require an active game
    if room.game_state is None or room.status != "playing":
        await _send(ws, {"type": "error", "message": "Game is not active."})
        return

    gs = room.game_state
    player_idx = _player_index(gs, player_id)

    if player_idx is None:
        await _send(ws, {"type": "error", "message": "Player not found in game."})
        return
    if gs.players[player_idx].auto_play:
        await _send(ws, {'type': 'error', 'message': '人机代理中，请先关闭代理再手动操作。'})
        return

    # A delayed response must not act on a later discard window.
    if "claim_generation" in data and msg_type in {"pung", "chow", "kong", "win", "skip"}:
        generation = data["claim_generation"]
        if type(generation) is not int or gs.phase != "claiming" or generation != gs.claim_generation:
            await _send(ws, {"type": "error", "message": "这次响应机会已结束，请按当前牌桌操作。"})
            return

    try:
        if msg_type == "discard":
            tile = data.get("tile")
            if not isinstance(tile, str):
                raise ValueError("Missing or invalid tile")
            gs.discard_tile(player_idx, tile)
        elif msg_type == "ready":
            if "tile" in data:
                raise ValueError("报听在摸牌前宣布，不需要选择弃牌")
            gs.declare_ready(player_idx)
        elif msg_type == "draw":
            gs.draw_tile(player_idx)
        elif msg_type == "lay_egg":
            gs.lay_egg(player_idx, data.get("kind"), data.get("tiles"))
        elif msg_type == "finish_eggs":
            gs.finish_eggs(player_idx)
        elif msg_type == "supplement_egg":
            if "tile" in data and not isinstance(data["tile"], str):
                raise ValueError("请选择要补蛋的牌")
            gs.supplement_egg(player_idx, data.get("egg_index"), data.get("tile"))
        elif msg_type == "win":
            gs.declare_win(player_idx)
        elif msg_type == "pung":
            gs.claim_pung(player_idx)
        elif msg_type == "chow":
            gs.claim_chow(player_idx, data.get("tiles", []))
        elif msg_type == "kong":
            tile = data.get("tile")
            if tile is None and gs.phase == "claiming":
                tile = gs.last_discard
            if not isinstance(tile, str):
                raise ValueError("Choose a valid kong tile")
            gs.claim_kong(player_idx, tile)
        elif msg_type == "skip":
            gs.skip_claim(player_idx)
        else:
            raise ValueError(f"Unknown message type: {msg_type!r}")
    except (ValueError, TypeError) as error:
        await _send(ws, {"type": "error", "message": str(error)})
        return

    await _broadcast_game_state(room_id)
    await _continue_game(room_id)
