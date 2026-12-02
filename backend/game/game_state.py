"""Authoritative three- or four-seat Changchun Mahjong state and validation."""
from __future__ import annotations

from time import monotonic
from collections import Counter
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Optional

from .tiles import build_deck, shuffle_deck, is_flower_tile, WIND_TILES, DRAGON_TILES
from .hand import can_pung, can_kong, can_chow
from .changchun import Treasure, FirstEggOpportunity, wall_finished
from .changchun_rules import PLAYABLE_TILES, score_hand, waiting_tiles, egg_options, can_supplement, violates_chow_single_rule, hand_requirement_progress

MIN_HAN = 1
DEALER_INITIAL_TILES = 14
NON_DEALER_INITIAL_TILES = 13
PLAYER_CONTROL_FIELDS = ('skip_chow', 'skip_pung', 'skip_kong', 'auto_play')


@dataclass
class PlayerState:
    id: str
    hand: list[str] = field(default_factory=list)
    melds: list[list[str]] = field(default_factory=list)
    flowers: list[str] = field(default_factory=list)
    score: int = 0
    is_ai: bool = False
    claims_pending: bool = False
    declared_ready: bool = False
    eggs: list[dict] = field(default_factory=list)
    concealed_kongs: set[int] = field(default_factory=set)
    egg_opportunity: FirstEggOpportunity = field(default_factory=FirstEggOpportunity)
    meld_sources: list[Optional[dict]] = field(default_factory=list)
    ready_discard_index: Optional[int] = None
    ready_discard_pending: bool = False
    skip_chow: bool = False
    skip_pung: bool = False
    skip_kong: bool = False
    auto_play: bool = False
    # Private declaration-time wait kinds; later visible counts may reach zero.
    declared_waits: Optional[tuple[str, ...]] = None

    @property
    def automated(self):
        return self.is_ai or self.auto_play

    def controls(self):
        return {name: getattr(self, name) for name in PLAYER_CONTROL_FIELDS}

    def hand_without_bonus(self):
        return [tile for tile in self.hand if not is_flower_tile(tile)]

    def full_tile_count(self):
        return len(self.hand)

    def effective_tile_count(self):
        return len(self.hand_without_bonus())


class GameState:
    def __init__(self, room_id, player_ids, dealer_idx=0, round_wind_idx=0):
        if (len(player_ids) not in (3, 4) or type(dealer_idx) is not int
                or dealer_idx not in range(len(player_ids))):
            raise ValueError('Mahjong requires three or four seats and a valid dealer.')
        self.room_id = room_id
        self.players = [PlayerState(pid) for pid in player_ids]
        # Flowers are not part of this Changchun ruleset.
        self.wall = shuffle_deck([t for t in build_deck() if not is_flower_tile(t)])
        self.treasure = Treasure()
        self.discards = [[] for _ in self.players]
        self.dealer_idx = dealer_idx
        self.round_wind_idx = round_wind_idx
        self.current_turn = dealer_idx
        self.phase = 'drawing'
        self.last_discard = None
        self.last_discard_player = None
        self.last_drawn_tile = None
        self.lingshang_pending = False
        self._pending_claims = set()
        self._skipped_claims = set()
        self._best_claim = None
        self._is_rob_kong_window = False
        self._rob_kong_tile = None
        self._rob_kong_player_idx = None
        self._pending_extension = None
        self.claim_generation = 0
        self.claim_opened_at = monotonic()
        self.winner = None
        self.winning_tile = None
        self.win_ron = None
        self.win_discarder_idx = None
        self.win_type = None
        self.han_breakdown = []
        self.han_total = 0
        self.kong_chip_transfers = {}
        self.payment_events = []
        self.first_discards = []
        self.four_winds_paid = False
        self.final_round = False
        self.scoring_hand = None
        self.pending_bao_win = None
        self._discard_waits_cache = {}

    @property
    def player_count(self):
        return len(self.players)

    def _player(self, idx):
        if type(idx) is not int or idx not in range(self.player_count):
            raise ValueError('Invalid player seat')
        return self.players[idx]

    def remaining_tiles(self):
        return len(self.wall) + len(self.treasure.revealed_tiles)

    def _draw_from_front(self):
        if not self.wall or wall_finished(self.wall, self.treasure.revealed_tiles):
            return None
        return self.wall.pop(0)

    def _draw_from_back(self):
        if not self.wall or wall_finished(self.wall, self.treasure.revealed_tiles):
            return None
        return self.wall.pop()

    def _collect_bonus_tiles(self, idx):
        # Compatibility entry point; the playable deck has no flowers.
        return []

    def deal_initial_tiles(self):
        for idx, player in enumerate(self.players):
            count = 14 if idx == self.dealer_idx else 13
            for _ in range(count):
                player.hand.append(self.wall.pop(0))
        self.current_turn = self.dealer_idx
        self.phase = 'discarding'
        self.last_drawn_tile = self.players[self.dealer_idx].hand[-1]
        self.players[self.dealer_idx].egg_opportunity.drawn()

    def _score(self, idx, tiles, winning_tile):
        p = self.players[idx]
        return score_hand(tiles, p.melds, p.eggs, p.concealed_kongs, winning_tile)

    def _waits(self, idx, hand=None):
        p = self.players[idx]
        return waiting_tiles(p.hand if hand is None else hand, p.melds, p.eggs)

    def discard_waits(self, idx):
        """Legal completing kinds after discarding one copy, without changing play.

        Results deliberately retain exhausted kinds. Their remaining upper bound
        is a separate, recipient-visible fact, not a rule for whether a hand waits.
        """
        p = self._player(idx)
        if (self.phase != 'discarding' or idx != self.current_turn
                or self.final_round or p.auto_play):
            return {}
        if len(p.hand) != 14 - 3 * (len(p.melds) + len(p.eggs)):
            return {}
        candidates = ([self.last_drawn_tile] if p.declared_ready else sorted(set(p.hand)))
        candidates = [tile for tile in candidates if tile in p.hand]
        # Only one cached hand per player. Neither wall nor opponents' private
        # data can affect the preview; repeated recipient/turn broadcasts reuse it.
        key = (tuple(sorted(p.hand)), tuple(tuple(meld) for meld in p.melds),
               tuple((egg['kind'], tuple(egg['tiles'])) for egg in p.eggs), tuple(candidates))
        cached = self._discard_waits_cache.get(idx)
        if cached is None or cached[0] != key:
            result = {}
            for tile in candidates:
                after = list(p.hand)
                after.remove(tile)
                waits = self._waits(idx, after)
                if waits:
                    result[tile] = tuple(waits)
            self._discard_waits_cache[idx] = (key, result)
        return {tile: list(waits) for tile, waits in self._discard_waits_cache[idx][1].items()}

    def possible_remaining_counts(self, idx):
        """Upper bounds from this player's known physical tiles, never the wall.

        Before/after a hypothetical discard the same physical tile stays known,
        so counting the current whole hand avoids subtracting the discard twice.
        """
        self._player(idx)
        known = Counter()
        for index, player in enumerate(self.players):
            if index == idx or (self.phase == 'ended' and player.id == self.winner):
                known.update(player.hand)
            for meld_index, meld in enumerate(player.melds):
                if index == idx or self.phase == 'ended' or meld_index not in player.concealed_kongs:
                    known.update(meld)
            for egg in player.eggs:
                known.update(egg['tiles'])
        for pile in self.discards:
            known.update(pile)
        # A supplement/added-kong offer is already public but has temporarily
        # left its owner's hand without yet entering a fixed group or river.
        if self.phase == 'claiming' and self._pending_extension:
            known.update([self._pending_extension['tile']])
        visible_treasure = self.treasure.view_for(self.players[idx].declared_ready or self.phase == 'ended')
        known.update(visible_treasure['expired_tiles'])
        if visible_treasure['active_tile'] is not None:
            known.update([visible_treasure['active_tile']])
        return {tile: max(0, min(4, 4 - known[tile])) for tile in PLAYABLE_TILES}

    def hand_requirements(self, idx):
        """Private, informational progress; it grants no gameplay action."""
        player = self._player(idx)
        progress = hand_requirement_progress(player.hand, player.melds, player.eggs)
        if self.phase == 'ended' and self.winner == player.id:
            status, label, explanation = 'winning', '已胡牌', '本局已按合法胡牌结算。'
        elif self.phase != 'ended' and 'win' in self.get_available_actions(idx):
            status, label, explanation = 'winning', '可胡牌', '当前有合法胡牌机会；以胡牌按钮及实际规则判定为准。'
        elif player.declared_ready:
            status, label, explanation = 'declared', '已报听', '已宣布报听，手牌锁定；杠牌须保留原有合法等张。'
        elif self._waits(idx):
            status, label, explanation = 'listening', '已听牌', '手牌已形成合法听牌；轮到自己摸牌前可选择报听，普通胡牌不强制报听。'
        elif self.discard_waits(idx):
            status, label, explanation = 'can_listen', '可听牌', '有合法弃牌可以形成听牌，可悬停手牌查看；当前尚未报听。'
        elif self.phase == 'ended':
            status, label, explanation = 'not_ready', '已结束', '本局已结束，不根据新规则重算历史胡牌结果。'
        else:
            status, label, explanation = 'not_ready', '未听牌', '尚未形成合法听牌；三项资格满足后，仍需完成合法牌型。'
        return {'listening': {'met': status != 'not_ready', 'state': status,
                              'label': label, 'description': explanation}, **progress}

    def egg_options(self, idx):
        p = self._player(idx)
        if p.declared_ready or self.final_round or not p.egg_opportunity.can_lay(self.phase, idx == self.current_turn):
            return []
        if (len(p.melds) + len(p.eggs) >= 4
                or violates_chow_single_rule(p.melds, p.eggs, added_sets=1)):
            return []
        laid_kinds = {egg['kind'] for egg in p.eggs}
        return [option for option in egg_options(p.hand) if option['kind'] not in laid_kinds]

    def finish_eggs(self, idx):
        p = self._player(idx)
        if not p.egg_opportunity.can_lay(self.phase, idx == self.current_turn):
            raise ValueError('Not in your first egg opportunity')
        p.egg_opportunity.finish()

    def lay_egg(self, idx, kind, tiles):
        if not isinstance(tiles, list) or len(tiles) != 3 or not all(isinstance(t, str) for t in tiles):
            raise ValueError('Choose exactly three tiles')
        choice = next((o for o in self.egg_options(idx) if o['kind'] == kind and Counter(o['tiles']) == Counter(tiles)), None)
        if choice is None:
            raise ValueError('Invalid egg or expired first-turn opportunity')
        p = self.players[idx]
        for tile in tiles:
            p.hand.remove(tile)
        p.eggs.append({'kind': kind, 'tiles': list(tiles)})
        self._pay_all(idx, 1, '下蛋')
        self._refresh_treasure()

    def can_declare_ready(self, idx):
        """A ready choice belongs to the player's ordinary pre-draw turn."""
        player = self._player(idx)
        if self.phase != 'drawing' or idx != self.current_turn or player.declared_ready:
            return False
        if not self.wall or wall_finished(self.wall, self.treasure.revealed_tiles):
            return False
        if self.egg_options(idx):
            return False
        # A winning draw may supply the missing terminal, but it cannot grant
        # pre-draw access to the treasure. Existing legal eggs qualify as usual.
        if not hand_requirement_progress(player.hand, player.melds, player.eggs)['terminals']['met']:
            return False
        return bool(self._waits(idx))

    def ready_discards(self, idx):
        """Compatibility field: ready declarations no longer select a discard."""
        self._player(idx)
        return []

    def listening_waits(self, idx):
        """Show this player's announced waits, never another player's hidden hand.

        The declaration snapshot survives replacement draws and supplements. In
        particular, a physically exhausted wait remains visible with a zero
        possible-remaining count instead of silently changing the announced set.
        """
        player = self._player(idx)
        if not player.declared_ready:
            return []
        if player.declared_waits is not None:
            return list(player.declared_waits)
        # Compatibility for old/manual states that set declared_ready directly.
        # Reconstruct only an identifiable thirteen-effective-tile base.
        hand = list(player.hand)
        base_count = 13 - 3 * (len(player.melds) + len(player.eggs))
        if len(hand) == base_count + 1:
            drawn = None
            if self.phase == 'ended' and self.winner == player.id and self.winning_tile in hand:
                drawn = self.winning_tile
            elif idx == self.current_turn and self.last_drawn_tile in hand:
                drawn = self.last_drawn_tile
            elif self.final_round and hand:
                # The last cycle retains each appended draw without discarding.
                drawn = hand[-1]
            if drawn is None:
                return []
            hand.remove(drawn)
        return self._waits(idx, hand) if len(hand) == base_count else []

    def declare_ready(self, idx):
        if not self.can_declare_ready(idx):
            raise ValueError('只能在自己的摸牌前、手牌已听牌时宣布报听')
        player = self.players[idx]
        player.declared_waits = tuple(self._waits(idx))
        player.declared_ready = True
        player.ready_discard_pending = True
        if self.treasure.tile is None:
            self.treasure.reveal(self.wall)
        self._refresh_treasure()
        # No tile is drawn or discarded until the treasure win check finishes.
        self._try_tongbao(idx)

    def _refresh_treasure(self):
        public_melds = []
        for p in self.players:
            public_melds.extend(m for i, m in enumerate(p.melds) if i not in p.concealed_kongs)
            public_melds.extend(e['tiles'] for e in p.eggs)
        self.treasure.refresh_if_exhausted(self.wall, self.discards, public_melds)

    def _try_tongbao(self, idx):
        p = self.players[idx]
        if self.phase != 'drawing' or idx != self.current_turn:
            return False
        if p.declared_ready and self.treasure.tile in self._waits(idx):
            tile = self.treasure.tile
            self._queue_bao_win(idx, tile, 8, p.hand + [tile], '通宝胡')
            return True
        return False

    def _queue_bao_win(self, idx, tile, multiplier, scoring_hand, win_type, score=None):
        """Freeze an established bao win until the acting player confirms it."""
        score = score or self._score(idx, scoring_hand, tile)
        if not score:
            raise ValueError('Invalid bao winning hand')
        self.pending_bao_win = {
            'player_idx': idx, 'winning_tile': tile, 'bao_multiplier': multiplier,
            'scoring_hand': list(scoring_hand), 'win_type': win_type,
            'score': deepcopy(score), 'require_confirmation': not self.players[idx].automated,
        }
        self.phase = 'winning'

    def pending_bao_win_for(self, idx):
        pending = self.pending_bao_win
        if self.phase != 'winning' or not pending or pending['player_idx'] != idx:
            return None
        return {'win_type': pending['win_type'], 'winning_tile': pending['winning_tile'],
                'bao_multiplier': pending['bao_multiplier'],
                'han_total': pending['score']['total'] * pending['bao_multiplier']}

    def draw_tile(self, idx):
        self._player(idx)
        if self.phase != 'drawing' or idx != self.current_turn:
            raise ValueError('Not your draw turn')
        if self.egg_options(idx):
            raise ValueError('Finish your pre-draw egg choice first')
        if wall_finished(self.wall, self.treasure.revealed_tiles):
            self.phase = 'ended'
            return None
        self._refresh_treasure()
        if self._try_tongbao(idx):
            return None
        self.final_round = self.final_round or self.remaining_tiles() <= 12 + self.player_count
        tile = self._draw_from_front()
        if tile is None:
            self.phase = 'ended'
            return None
        self.players[idx].hand.append(tile)
        self.players[idx].egg_opportunity.drawn()
        self.last_drawn_tile = tile
        self.lingshang_pending = False
        self.phase = 'discarding'
        self._after_draw(idx)
        return tile

    def _after_draw(self, idx):
        p = self.players[idx]
        if p.declared_ready and self.last_drawn_tile == self.treasure.tile:
            hand = list(p.hand)
            hand.remove(self.last_drawn_tile)
            waits = self._waits(idx, hand)
            scores = [(self._score(idx, hand + [t], t), t) for t in waits]
            scores = [(s, t) for s, t in scores if s]
            if scores:
                score, tile = max(scores, key=lambda item: item[0]['total'])
                self._queue_bao_win(idx, self.last_drawn_tile, 4, hand + [tile], '摸宝胡', score)
                return
        if self.final_round or self.remaining_tiles() <= 12:
            score = self._score(idx, p.hand, self.last_drawn_tile)
            if score:
                self._finalize_win(idx, self.last_drawn_tile, False)
            elif self.remaining_tiles() <= 12:
                self.phase = 'ended'
            else:
                # Final-cycle draws stay in each hand; no discard/claim window.
                self._advance_turn()

    def _replacement(self, idx):
        self.final_round = self.final_round or self.remaining_tiles() <= 12 + self.player_count
        tile = self._draw_from_back()
        if tile is None:
            self.phase = 'ended'
            return
        self.players[idx].hand.append(tile)
        self.current_turn = idx
        self.last_drawn_tile = tile
        self.last_discard = self.last_discard_player = None
        self.phase = 'discarding'
        self.lingshang_pending = True
        self._after_draw(idx)

    def discard_tile(self, idx, tile):
        p = self._player(idx)
        if p.declared_ready and tile != self.last_drawn_tile:
            raise ValueError('报听后只能打出刚摸到的牌')
        self._discard(idx, tile)

    def _discard(self, idx, tile):
        if self.phase != 'discarding' or idx != self.current_turn or self.final_round:
            raise ValueError('Cannot discard now')
        p = self.players[idx]
        if tile not in p.hand:
            raise ValueError('Tile is not in your hand')
        p.hand.remove(tile)
        p.egg_opportunity.finish()
        self.discards[idx].append(tile)
        if p.ready_discard_pending:
            p.ready_discard_index = len(self.discards[idx]) - 1
            p.ready_discard_pending = False
        if self.player_count == 4 and len(self.first_discards) < 4:
            self.first_discards.append((idx, tile))
            expected = [(self.dealer_idx + n) % 4 for n in range(4)]
            if len(self.first_discards) == 4 and [i for i, _ in self.first_discards] == expected:
                tiles = [t for _, t in self.first_discards]
                if len(set(tiles)) == 1 and tile in WIND_TILES:
                    self._pay_all(self.dealer_idx, -1, '四风连打')
                    self.four_winds_paid = True
        self.last_discard = tile
        self.last_discard_player = idx
        self.last_drawn_tile = None
        self.lingshang_pending = False
        self._open_claim_window()
        self._refresh_treasure()

    def _pay_all(self, idx, amount, reason):
        for i, p in enumerate(self.players):
            delta = (self.player_count - 1) * amount if i == idx else -amount
            self.kong_chip_transfers[p.id] = self.kong_chip_transfers.get(p.id, 0) + delta
        self.payment_events.append({'player_idx': idx, 'per_player': amount, 'reason': reason})

    def record_kong_payment(self, idx, tile=None, concealed=False):
        amount = 2 if concealed else 1
        if tile in DRAGON_TILES:
            amount *= 2
        self._pay_all(idx, amount, '暗杠' if concealed else '明杠')

    def supplement_options(self, idx):
        p = self._player(idx)
        if self.phase != 'discarding' or idx != self.current_turn or self.final_round:
            return []
        # Finish choosing initial egg groups before extending any of them.
        if self.egg_options(idx):
            return []
        # Before declaring ready, existing hand tiles may supplement an egg too.
        # Once ready, only the newly drawn tile can leave the locked hand.
        tiles = [self.last_drawn_tile] if p.declared_ready else list(dict.fromkeys(p.hand))
        return [{'egg_index': i, 'tile': tile}
                for i, egg in enumerate(p.eggs) for tile in tiles
                if tile in p.hand and can_supplement(egg, tile)]

    def supplement_egg(self, idx, egg_index, tile=None):
        # Older clients omitted tile because their only option was last_drawn_tile.
        if tile is None:
            tile = self.last_drawn_tile
        if (type(egg_index) is not int or not isinstance(tile, str)
                or not any(o['egg_index'] == egg_index and o['tile'] == tile for o in self.supplement_options(idx))):
            raise ValueError('当前不能用这张牌补这个蛋，请重新选择')
        self.players[idx].egg_opportunity.finish()
        self.players[idx].hand.remove(tile)
        self._pending_extension = {'kind': 'egg', 'player_idx': idx, 'index': egg_index, 'tile': tile}
        self.last_discard = tile
        self.last_discard_player = idx
        self._open_claim_window()

    def _kong_preserves_waits(self, idx, tile, from_discard=False):
        """A ready hand can kong only if its legal completing tile kinds stay equal."""
        p = self._player(idx)
        if not p.declared_ready:
            return True
        before, after = list(p.hand), list(p.hand)
        melds = [list(meld) for meld in p.melds]
        if from_discard:
            if after.count(tile) < 3:
                return False
            for _ in range(3):
                after.remove(tile)
            melds.append([tile] * 4)
        else:
            if tile != self.last_drawn_tile or self.last_drawn_tile not in before:
                return False
            before.remove(self.last_drawn_tile)
            extend = next((i for i, meld in enumerate(melds)
                           if len(meld) == 3 and all(member == tile for member in meld)), None)
            if extend is not None:
                after.remove(tile)
                melds[extend].append(tile)
            elif after.count(tile) == 4:
                for _ in range(4):
                    after.remove(tile)
                melds.append([tile] * 4)
            else:
                return False
        original_waits = set(waiting_tiles(before, p.melds, p.eggs))
        return bool(original_waits) and original_waits == set(waiting_tiles(after, melds, p.eggs))

    def _kong_tiles(self, idx):
        p = self.players[idx]
        counts = Counter(p.hand)
        tiles = ({t for t, n in counts.items() if n == 4}
                 if not violates_chow_single_rule(p.melds, p.eggs, added_sets=1) else set())
        # Adding to an existing pung changes no fixed-set count.
        tiles.update(m[0] for m in p.melds if len(m) == 3 and len(set(m)) == 1 and counts[m[0]])
        # A ready player can use the newly drawn tile for kong; no arbitrary hand edits.
        if p.declared_ready:
            tiles &= {self.last_drawn_tile}
            tiles = {tile for tile in tiles if self._kong_preserves_waits(idx, tile)}
        return sorted(tiles)

    def kong_options(self, idx):
        if self.phase != 'discarding' or idx != self.current_turn or self.final_round or self._player(idx).skip_kong:
            return []
        return self._kong_tiles(idx)

    @staticmethod
    def _append_meld(player, tiles, kind, from_player=None, called_tile=None):
        # Legacy/manual states may not have metadata for their existing melds.
        while len(player.meld_sources) < len(player.melds):
            player.meld_sources.append(None)
        player.melds.append(list(tiles))
        player.meld_sources.append({
            'kind': kind,
            'from_player': from_player,
            'called_tile': called_tile,
        })

    @staticmethod
    def _mark_added_kong(player, meld_index, tile):
        while len(player.meld_sources) < len(player.melds):
            player.meld_sources.append(None)
        source = player.meld_sources[meld_index]
        player.meld_sources[meld_index] = {
            'kind': 'added_kong',
            'from_player': source.get('from_player') if source else None,
            'called_tile': source.get('called_tile', tile) if source else tile,
        }

    def claim_kong(self, idx, tile):
        p = self._player(idx)
        if p.skip_kong:
            raise ValueError('已开启不杠，请先关闭后再操作')
        if self.phase == 'discarding' and idx == self.current_turn:
            if self.final_round or tile not in self._kong_tiles(idx):
                raise ValueError('Invalid kong')
            extend = next((i for i, m in enumerate(p.melds) if len(m) == 3 and len(set(m)) == 1 and m[0] == tile), None)
            p.egg_opportunity.finish()
            if extend is not None:
                p.hand.remove(tile)
                self._pending_extension = {'kind': 'kong', 'player_idx': idx, 'index': extend, 'tile': tile}
                self._is_rob_kong_window = True
                self._rob_kong_tile = tile
                self._rob_kong_player_idx = idx
                self.last_discard = tile
                self.last_discard_player = idx
                self._open_claim_window()
            else:
                for _ in range(4):
                    p.hand.remove(tile)
                p.concealed_kongs.add(len(p.melds))
                self._append_meld(p, [tile] * 4, 'concealed_kong')
                self.record_kong_payment(idx, tile, True)
                self._replacement(idx)
            return True
        if tile != self.last_discard or 'kong' not in self.get_available_actions(idx):
            raise ValueError('Cannot claim this kong')
        self._submit_claim(idx, 'kong', [])
        return True

    def claim_pung(self, idx):
        if 'pung' not in self.get_available_actions(idx):
            raise ValueError('Cannot claim this pung')
        self._submit_claim(idx, 'pung', [])
        return True

    def claim_chow(self, idx, tiles):
        if 'chow' not in self.get_available_actions(idx) or not isinstance(tiles, list) or len(tiles) != 2 or not all(isinstance(t, str) for t in tiles):
            raise ValueError('Cannot chow: only normal upper-seat discards may be eaten')
        if sorted(tiles + [self.last_discard]) not in [sorted(c) for c in can_chow(self.players[idx].hand, self.last_discard)]:
            raise ValueError('Invalid chow tiles')
        self._submit_claim(idx, 'chow', tiles)
        return True

    def _claim_priority(self, kind):
        return {'win': 3, 'pung': 2, 'kong': 2, 'chow': 1}.get(kind, 0)

    def _seat_distance(self, idx):
        return (idx - self.last_discard_player) % self.player_count

    def _claim_rank(self, kind, idx):
        return (-self._claim_priority(kind), self._seat_distance(idx))

    def _submit_claim(self, idx, kind, tiles):
        if idx in self._skipped_claims:
            raise ValueError('Already responded')
        claim = {'player_idx': idx, 'type': kind, 'tiles': list(tiles)}
        best = self._best_claim
        if best is None or self._claim_rank(kind, idx) < self._claim_rank(best['type'], best['player_idx']):
            self._best_claim = claim
        self._skipped_claims.add(idx)
        self._check_claim_window_closed()

    def _open_claim_window(self):
        self._pending_claims = set(range(self.player_count)) - {self.last_discard_player}
        self._skipped_claims.clear()
        self._best_claim = None
        self.claim_generation += 1
        self.claim_opened_at = monotonic()
        self.phase = 'claiming'

    def skip_claim(self, idx):
        self._player(idx)
        if self.phase != 'claiming':
            raise ValueError('Not in claiming phase')
        if idx not in self._pending_claims:
            return
        self._skipped_claims.add(idx)
        self._check_claim_window_closed()

    def _check_claim_window_closed(self):
        if self.phase != 'claiming':
            return
        if self._best_claim is not None:
            best_rank = self._claim_rank(self._best_claim['type'], self._best_claim['player_idx'])
            for idx in sorted(self._pending_claims - self._skipped_claims):
                can_beat = any(self._claim_priority(action) > 0 and self._claim_rank(action, idx) < best_rank
                               for action in self.get_available_actions(idx))
                if not can_beat:
                    # A committed response can only be replaced by a stronger
                    # one. Lower responses no longer affect this window.
                    self._skipped_claims.add(idx)
        if self._pending_claims.issubset(self._skipped_claims):
            self._resolve_claims()

    def _clear_claims(self):
        self._pending_claims.clear()
        self._skipped_claims.clear()
        self._best_claim = None
        self._is_rob_kong_window = False
        self._rob_kong_tile = self._rob_kong_player_idx = None

    def _advance_turn(self):
        self.current_turn = (self.current_turn + 1) % self.player_count
        self.last_discard = self.last_discard_player = self.last_drawn_tile = None
        self.phase = 'ended' if wall_finished(self.wall, self.treasure.revealed_tiles) else 'drawing'
        self._clear_claims()

    def _resolve_claims(self):
        claim, extension = self._best_claim, self._pending_extension
        self._pending_extension = None
        if claim is None:
            if extension:
                p = self.players[extension['player_idx']]
                if extension['kind'] == 'egg':
                    p.eggs[extension['index']]['tiles'].append(extension['tile'])
                    self._pay_all(extension['player_idx'], 1, '补蛋')
                else:
                    p.melds[extension['index']].append(extension['tile'])
                    self._mark_added_kong(p, extension['index'], extension['tile'])
                    self.record_kong_payment(extension['player_idx'], extension['tile'])
                self._clear_claims()
                self._refresh_treasure()
                self._replacement(extension['player_idx'])
            else:
                self._advance_turn()
            return
        idx, kind = claim['player_idx'], claim['type']
        tile, discarder = self.last_discard, self.last_discard_player
        p = self.players[idx]
        if extension is None:
            claimed_index = len(self.discards[discarder]) - 1
            self.discards[discarder].pop()
            if self.players[discarder].ready_discard_index == claimed_index:
                self.players[discarder].ready_discard_index = None
                self.players[discarder].ready_discard_pending = self.players[discarder].declared_ready
        if kind == 'win':
            p.hand.append(tile)
            self._finalize_win(idx, tile, True)
            self._clear_claims()
            return
        # Mark players skipped over by a pung before their first normal turn.
        if kind == 'pung':
            skipped = (discarder + 1) % self.player_count
            while skipped != idx:
                self.players[skipped].egg_opportunity.skipped_by_pung()
                skipped = (skipped + 1) % self.player_count
        if kind in ('pung', 'chow'):
            p.egg_opportunity.claimed_first_meld()
        else:
            p.egg_opportunity.finish()
        if kind == 'chow':
            for t in claim['tiles']:
                p.hand.remove(t)
            self._append_meld(p, sorted(claim['tiles'] + [tile]), 'chow', discarder, tile)
        else:
            copies = 3 if kind == 'kong' else 2
            for _ in range(copies):
                p.hand.remove(tile)
            meld_kind = 'open_kong' if kind == 'kong' else 'pung'
            self._append_meld(p, [tile] * (copies + 1), meld_kind, discarder, tile)
        self._clear_claims()
        self.current_turn = idx
        self.phase = 'discarding'
        self.last_discard = self.last_discard_player = self.last_drawn_tile = None
        self._refresh_treasure()
        if kind == 'kong':
            self.record_kong_payment(idx, tile)
            self._replacement(idx)

    def declare_win(self, idx):
        if 'win' not in self.get_available_actions(idx):
            raise ValueError('Hand is not a winning hand or it is not your turn')
        if self.phase == 'winning':
            pending = self.pending_bao_win
            self._finalize_win(idx, pending['winning_tile'], False, pending['bao_multiplier'],
                               pending['scoring_hand'], pending['win_type'], pending['score'])
            return {'pending': False, 'winner': self.winner, 'winning_tile': self.winning_tile,
                    'ron': False, 'score': self.han_total}
        if self.phase == 'claiming':
            tile = self.last_discard
            self._submit_claim(idx, 'win', [])
            return {'pending': self.phase != 'ended', 'winner': self.players[idx].id, 'winning_tile': tile, 'ron': True, 'score': self.han_total}
        self._finalize_win(idx, self.last_drawn_tile, False)
        return {'pending': False, 'winner': self.winner, 'winning_tile': self.winning_tile, 'ron': False, 'score': self.han_total}

    def _finalize_win(self, idx, tile, ron=False, bao_multiplier=1, scoring_hand=None, win_type=None, score=None):
        p = self.players[idx]
        score = score or self._score(idx, p.hand if scoring_hand is None else scoring_hand, tile)
        if not score:
            raise ValueError('Invalid winning hand')
        self.scoring_hand = list(p.hand if scoring_hand is None else scoring_hand)
        self.han_breakdown = list(score['breakdown'])
        self.han_total = score['total'] * bao_multiplier
        if bao_multiplier > 1:
            self.han_breakdown.append({'name_cn': win_type, 'name_en': win_type, 'fan': bao_multiplier, 'multiplier': bao_multiplier})
        self.winner, self.winning_tile = p.id, tile
        self.win_ron = ron
        self.win_discarder_idx = self.last_discard_player if ron else None
        self.win_type = win_type or ('点炮胡' if ron else '自摸')
        self.phase = 'ended'
        self.pending_bao_win = None
        p.score = self.han_total

    def get_available_actions(self, idx):
        p = self._player(idx)
        if self.phase == 'ended':
            return []
        if self.phase == 'winning':
            return ['win'] if self.pending_bao_win and idx == self.current_turn == self.pending_bao_win['player_idx'] else []
        actions = []
        if idx == self.current_turn and self.phase == 'drawing':
            if self.egg_options(idx):
                return ['lay_egg', 'finish_eggs']
            return ['ready', 'draw'] if self.can_declare_ready(idx) else ['draw']
        if idx == self.current_turn and self.phase == 'discarding':
            actions.append('discard')
            if self.last_drawn_tile and self._score(idx, p.hand, self.last_drawn_tile):
                actions.append('win')
            if self._kong_tiles(idx) and not self.final_round:
                actions.append('kong')
            if self.egg_options(idx):
                actions.extend(['lay_egg', 'finish_eggs'])
            if self.supplement_options(idx):
                actions.append('supplement_egg')
        if self.phase == 'claiming' and idx in self._pending_claims and idx not in self._skipped_claims:
            tile = self.last_discard
            actions.append('skip')
            if self._score(idx, p.hand + [tile], tile):
                actions.append('win')
            if self._is_rob_kong_window:
                return actions
            may_add_set = not violates_chow_single_rule(p.melds, p.eggs, added_sets=1)
            if not p.declared_ready and may_add_set and can_pung(p.hand, tile):
                actions.append('pung')
            if self._pending_extension is None:
                if (may_add_set and can_kong(p.hand, tile) and not self.final_round
                        and self._kong_preserves_waits(idx, tile, from_discard=True)):
                    actions.append('kong')
                if (not p.declared_ready and idx == (self.last_discard_player + 1) % self.player_count
                        and not violates_chow_single_rule(p.melds, p.eggs, added_sets=1, adding_chow=True)
                        and can_chow(p.hand, tile)):
                    actions.append('chow')
        actions = [action for action in actions
                   if not (action in ('chow', 'pung', 'kong') and getattr(p, f'skip_{action}'))]
        if self.phase == 'claiming' and self._best_claim is not None:
            best = self._best_claim
            best_rank = self._claim_rank(best['type'], best['player_idx'])
            actions = [action for action in actions if action == 'skip'
                       or self._claim_rank(action, idx) < best_rank]
        return actions

    def to_dict(self, viewing_player_idx: Optional[int] = None):
        """Build a view: own/winning hand only; fixed groups and treasure reveal at end."""
        players = []
        for idx, player in enumerate(self.players):
            reveal_fixed = self.phase == 'ended' or idx == viewing_player_idx
            reveal_hand = idx == viewing_player_idx or (self.phase == 'ended' and player.id == self.winner)
            melds = [
                list(meld) if reveal_fixed or index not in player.concealed_kongs else [None] * 4
                for index, meld in enumerate(player.melds)
            ]
            sources = []
            for index in range(len(player.melds)):
                if index in player.concealed_kongs:
                    # No source or called tile exists for a concealed kong.
                    sources.append({'kind': 'concealed_kong', 'from_player': None, 'called_tile': None})
                else:
                    source = player.meld_sources[index] if index < len(player.meld_sources) else None
                    sources.append(dict(source) if source else None)
            hand = (
                {'tiles': list(player.hand), 'hidden': False}
                if reveal_hand else {'hidden': True, 'count': len(player.hand)}
            )
            players.append({
                'index': idx,
                'id': player.id,
                'hand': hand,
                'melds': melds,
                'meld_sources': sources,
                'eggs': [{'kind': egg['kind'], 'tiles': list(egg['tiles'])} for egg in player.eggs],
                'flowers': list(player.flowers),
                'score': player.score,
                'is_ai': player.is_ai,
                'auto_play': player.auto_play,
                'claims_pending': idx in self._pending_claims,
                'declared_ready': player.declared_ready,
                'ready_discard_index': player.ready_discard_index,
            })
        viewer_ready = viewing_player_idx is not None and self.players[viewing_player_idx].declared_ready
        claim_type = 'normal'
        if self._is_rob_kong_window:
            claim_type = 'rob_kong'
        elif self._pending_extension:
            claim_type = 'supplement_egg'
        state = {
            'room_id': self.room_id,
            'player_count': self.player_count,
            'phase': self.phase,
            'current_turn': self.current_turn,
            'dealer_idx': self.dealer_idx,
            'round_wind_idx': self.round_wind_idx,
            'last_discard': self.last_discard,
            'last_discard_player': self.last_discard_player,
            'last_drawn_tile': self.last_drawn_tile if viewing_player_idx == self.current_turn else None,
            'claim_type': claim_type,
            'claim_generation': self.claim_generation,
            'wall_remaining': self.remaining_tiles(),
            'treasure': self.treasure.view_for(viewer_ready or self.phase == 'ended'),
            'discards': [list(pile) for pile in self.discards],
            'players': players,
            'winner': self.winner,
            'winning_tile': self.winning_tile,
            'win_type': self.win_type,
            'win_ron': self.win_ron,
            'win_discarder_idx': self.win_discarder_idx,
            'han_breakdown': list(self.han_breakdown),
            'han_total': self.han_total,
            'scoring_hand': list(self.scoring_hand) if self.scoring_hand is not None else None,
            'payment_events': list(self.payment_events),
            'side_payments': dict(self.kong_chip_transfers),
            'final_round': self.final_round,
            'available_actions': [],
            'egg_options': [],
            'kong_options': [],
            'ready_discards': [],
            'ready_available': False,
            'ready_waits': [],
            'listening_waits': [],
            'hand_requirements': None,
            'discard_waits': {},
            'possible_remaining_counts': {},
            'supplement_options': [],
            'pending_bao_win': self.pending_bao_win_for(viewing_player_idx),
            'self_controls': self.players[viewing_player_idx].controls() if viewing_player_idx is not None else None,
        }
        if viewing_player_idx is not None:
            manual = not self.players[viewing_player_idx].auto_play
            ready_available = manual and self.can_declare_ready(viewing_player_idx)
            state.update({
                'available_actions': self.get_available_actions(viewing_player_idx) if manual else [],
                'egg_options': self.egg_options(viewing_player_idx) if manual else [],
                'kong_options': self.kong_options(viewing_player_idx) if manual else [],
                'ready_discards': [],
                'ready_available': ready_available,
                'ready_waits': self._waits(viewing_player_idx) if ready_available else [],
                'listening_waits': self.listening_waits(viewing_player_idx),
                'hand_requirements': self.hand_requirements(viewing_player_idx),
                'discard_waits': self.discard_waits(viewing_player_idx),
                'possible_remaining_counts': self.possible_remaining_counts(viewing_player_idx),
                'supplement_options': self.supplement_options(viewing_player_idx) if manual else [],
            })
        return state
