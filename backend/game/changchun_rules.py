"""Pure hand, egg and multiplier rules for the agreed Changchun variant.

One-bamboo is wild only inside eggs. Egg/kong payments and self-draw/discard
payment multipliers are handled by the game settlement layer.
"""

from collections import Counter
from itertools import combinations

from .hand import _extract_all_melds_recursive, _is_chow, find_pairs
from .tiles import DRAGON_TILES, HONOR_TILES, SUITS, WIND_TILES, get_number, get_suit


WILDCARD = "BAMBOO_1"
PLAYABLE_TILES = tuple(
    [f"{suit}_{number}" for suit in SUITS for number in range(1, 10)]
    + sorted(HONOR_TILES)
)
_TILE_SET = frozenset(PLAYABLE_TILES)
EGG_GROUPS = {
    "wind": WIND_TILES,
    "dragon": DRAGON_TILES,
    "one": frozenset(f"{suit}_1" for suit in SUITS),
    "nine": frozenset(f"{suit}_9" for suit in SUITS),
}
TERMINALS_AND_HONORS = (
    EGG_GROUPS["one"] | EGG_GROUPS["nine"] | HONOR_TILES
)


def _initial_egg_valid(kind, tiles):
    if len(tiles) != 3:
        return False
    natural = [tile for tile in tiles if tile != WILDCARD]
    if kind == "wild":
        return not natural
    return (
        kind in EGG_GROUPS
        and bool(natural)
        and len(set(natural)) == len(natural)
        and all(tile in EGG_GROUPS[kind] for tile in natural)
    )


def egg_options(hand):
    """Return each legal three-tile multiset once, with its chosen egg kind.

    Three one-bamboos produce only the explicit wild egg. A two-wildcard
    combination with a natural tile uses the natural tile's egg category.
    """
    result = []
    for tiles in sorted(set(combinations(sorted(hand), 3))):
        for kind in (*EGG_GROUPS, "wild"):
            if _initial_egg_valid(kind, tiles):
                result.append({"kind": kind, "tiles": list(tiles)})
    return result


def can_supplement(egg, tile):
    """A supplement may repeat a natural member; one-bamboo remains wild."""
    kind = egg.get("kind")
    if kind == "wild":
        return tile in TERMINALS_AND_HONORS
    return kind in EGG_GROUPS and (tile == WILDCARD or tile in EGG_GROUPS[kind])


def _egg_valid(egg):
    tiles = egg.get("tiles", [])
    return (
        _initial_egg_valid(egg.get("kind"), tiles[:3])
        and all(can_supplement(egg, tile) for tile in tiles[3:])
    )


def _pung_or_kong(meld):
    return len(meld) in (3, 4) and len(set(meld)) == 1


def hand_requirement_progress(concealed, melds=(), eggs=()):
    """Read-only eligibility progress, not a replacement for legal win checks."""
    valid_melds = [meld for meld in melds if _pung_or_kong(meld) or _is_chow(meld)]
    valid_eggs = [egg for egg in eggs if _egg_valid(egg)]
    natural = list(concealed) + [tile for meld in valid_melds for tile in meld]
    full_egg = any(egg['kind'] in ('one', 'nine', 'wild') for egg in valid_eggs)
    suits = {get_suit(tile) for tile in natural} - {None}
    missing = [] if full_egg else [suit for suit in SUITS if suit not in suits]
    has_terminal = bool(valid_eggs) or any(tile in TERMINALS_AND_HONORS for tile in natural)
    counts = Counter(concealed)
    # A seven-pairs shape (including an available discard into that wait) can
    # satisfy the pung exemption independently of the suit/terminal progress.
    odd = sum(count % 2 for count in counts.values())
    pairs_route = (not melds and not eggs and all(tile in _TILE_SET and 1 <= count <= 4 for tile, count in counts.items())
                   and ((len(concealed) == 13 and odd == 1) or (len(concealed) == 14 and odd in (0, 2))))
    if valid_eggs:
        via, explanation = 'egg', '已有合法蛋组，满足刻子条件；仍需完成合法胡牌牌型。'
    elif pairs_route:
        via, explanation = 'seven_pairs', '可按七对或豪七对牌型豁免刻子；三门和幺九仍需满足。'
    elif any(_pung_or_kong(meld) for meld in valid_melds) or any(count >= 3 for count in counts.values()):
        via, explanation = 'pung', '已有刻子、杠或手中三张同牌；最终仍须有合法胡牌分解。'
    elif any(counts[tile] >= 2 for tile in DRAGON_TILES):
        via, explanation = 'dragon_pair', '手中已有中、发或白的对子，可代替刻子条件。'
    else:
        via, explanation = 'none', '需要刻子、三元对子或合法蛋组；七对和豪七对牌型可豁免。'
    suit_names = {'CHARACTERS': '万', 'CIRCLES': '筒', 'BAMBOO': '条'}
    return {
        'three_suits': {'met': not missing, 'label': '三门', 'missing_suits': missing,
                        'description': '幺蛋、九蛋或三一条蛋已满足三门。' if full_egg
                        else '万、筒、条三门已齐。' if not missing
                        else '还缺' + '、'.join(suit_names[suit] for suit in missing) + '；风蛋和元蛋不补花色。'},
        'terminals': {'met': has_terminal, 'label': '幺九',
                      'description': '已有幺九、字牌或合法蛋组。' if has_terminal
                      else '需要至少一张一、九或字牌；合法蛋组也满足此条件。'},
        'pung': {'met': via != 'none', 'label': '刻字', 'via': via, 'description': explanation},
    }


def violates_chow_single_rule(melds, eggs=(), *, added_sets=0, adding_chow=False):
    """Chowed hands may not reach four fixed sets and a single concealed wait.

    Eggs count as fixed sets regardless of supplements or closed-hand status.
    Actual meld tiles also cover legacy states without call-source metadata.
    """
    return (len(melds) + len(eggs) + added_sets >= 4
            and (adding_chow or any(_is_chow(meld) for meld in melds)))


def _winning_options(concealed, melds, eggs):
    """Enumerate valid decompositions without recombining fixed melds/eggs."""
    fixed_count = len(melds) + len(eggs)
    if (fixed_count > 4 or len(concealed) != 14 - 3 * fixed_count
            or violates_chow_single_rule(melds, eggs)):
        return []
    if not all(_pung_or_kong(meld) or _is_chow(meld) for meld in melds):
        return []
    if not all(_egg_valid(egg) for egg in eggs):
        return []

    natural_tiles = list(concealed) + [tile for meld in melds for tile in meld]
    physical_tiles = natural_tiles + [tile for egg in eggs for tile in egg["tiles"]]
    counts = Counter(physical_tiles)
    if any(tile not in _TILE_SET or count > 4 for tile, count in counts.items()):
        return []

    full_qualification = any(egg["kind"] in ("one", "nine", "wild") for egg in eggs)
    # A wildcard inside an honor egg represents an honor, not the bamboo suit.
    suits = {get_suit(tile) for tile in natural_tiles} - {None}
    if not full_qualification and suits != set(SUITS):
        return []
    if not eggs and not any(tile in TERMINALS_AND_HONORS for tile in natural_tiles):
        return []

    result = []
    pair_counts = Counter(concealed)
    if not fixed_count and len(concealed) == 14 and all(count in (2, 4) for count in pair_counts.values()):
        result.append({"pair": None, "seven_pairs": True, "all_pungs": False,
                       "luxury_seven_pairs": any(count == 4 for count in pair_counts.values())})

    fixed_pung = bool(eggs) or any(_pung_or_kong(meld) for meld in melds)
    fixed_all_pungs = all(_pung_or_kong(meld) for meld in melds)
    hand = sorted(concealed)
    for pair in find_pairs(hand):
        remaining = list(hand)
        remaining.remove(pair)
        remaining.remove(pair)
        decompositions = []
        _extract_all_melds_recursive(remaining, [], decompositions)
        for groups in decompositions:
            group_pungs = [_pung_or_kong(group) for group in groups]
            if not (fixed_pung or any(group_pungs) or pair in DRAGON_TILES):
                continue
            result.append({
                "pair": pair,
                "seven_pairs": False,
                "all_pungs": fixed_all_pungs and all(group_pungs),
                "middle_tiles": {sorted(group, key=get_number)[1]
                                 for group in groups if _is_chow(group)},
                "edge_tiles": {tile for group in groups if _is_chow(group)
                               for tile in group
                               if (get_number(tile) == 3 and {get_number(t) for t in group} == {1, 2, 3})
                               or (get_number(tile) == 7 and {get_number(t) for t in group} == {7, 8, 9})},
            })
    return result


def is_winning_hand(concealed, melds=(), eggs=()):
    """Apply structure, three-suit, terminal/honor and pung/dragon-pair limits."""
    return bool(_winning_options(concealed, melds, eggs))


def waiting_tiles(hand13, melds=(), eggs=()):
    """Return legal completing tiles; counts include fixed eggs and kongs."""
    fixed_count = len(melds) + len(eggs)
    if len(hand13) != 13 - 3 * fixed_count:
        return []
    return [tile for tile in PLAYABLE_TILES if is_winning_hand(list(hand13) + [tile], melds, eggs)]


def score_hand(concealed, melds=(), eggs=(), concealed_kongs=(), winning_tile=None):
    """Return the largest legal hand multiplier, or None for an invalid hand.

    concealed_kongs contains indices into melds. Eggs preserve closed-hand
    status. Bao bonuses and payer/dealer multipliers are applied separately.
    """
    options = _winning_options(concealed, melds, eggs)
    if not options:
        return None
    concealed_indices = set(concealed_kongs)
    if any(index not in range(len(melds)) or len(melds[index]) != 4
           or not _pung_or_kong(melds[index]) for index in concealed_indices):
        raise ValueError("Concealed kong metadata must identify actual four-tile kongs")
    closed = all(index in concealed_indices for index in range(len(melds)))
    has_winning_tile = winning_tile is not None and winning_tile in concealed
    unique_wait = None
    scores = []
    for option in options:
        single_wait = has_winning_tile and (
            option["pair"] == winning_tile or winning_tile in option.get("middle_tiles", ())
            or winning_tile in option.get("edge_tiles", ()))
        if has_winning_tile and not single_wait:
            if unique_wait is None:
                before_win = list(concealed)
                before_win.remove(winning_tile)
                # Check legal tile kinds, never visible/dead copies. The legality
                # evaluator does not call score_hand, so this cannot recurse.
                # Stop at a second kind instead of scoring all possible draws.
                unique_wait = not any(
                    is_winning_hand(before_win + [tile], melds, eggs)
                    for tile in PLAYABLE_TILES if tile != winning_tile)
            single_wait = unique_wait
        single_wait = single_wait and not option['seven_pairs']
        breakdown = []
        for applies, name_cn, name_en, factor in (
            (closed and not option["seven_pairs"], "门前清", "Closed hand", 2),
            (single_wait and not option["seven_pairs"], "单吊", "Single wait", 2),
            (option["all_pungs"], "对对胡", "All pungs", 4),
            (option["seven_pairs"] and not option.get("luxury_seven_pairs"), "小七对", "Seven pairs", 8),
            (option.get("luxury_seven_pairs", False), "豪七对", "Luxury seven pairs", 16),
        ):
            if applies:
                breakdown.append({"name_cn": name_cn, "name_en": name_en,
                                  "fan": factor, "multiplier": factor})
        total = 1
        for item in breakdown:
            total *= item["multiplier"]
        scores.append({"total": total, "breakdown": breakdown,
                       "seven_pairs": option["seven_pairs"],
                       "luxury_seven_pairs": option.get("luxury_seven_pairs", False),
                       "all_pungs": option["all_pungs"], "single_wait": single_wait})
    return max(scores, key=lambda score: score["total"])
