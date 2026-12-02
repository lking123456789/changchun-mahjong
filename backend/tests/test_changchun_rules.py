"""Regression cases for user-defined Changchun hand and egg rules."""

import pytest

from game.changchun_rules import (
    can_supplement,
    egg_options,
    is_winning_hand,
    score_hand,
    waiting_tiles,
)


def suit(prefix, numbers):
    return [f"{prefix}_{number}" for number in numbers]


def ordinary_hand():
    return (suit("BAMBOO", [1, 1, 1, 5, 5])
            + suit("CIRCLES", [2, 3, 4])
            + suit("CHARACTERS", [2, 3, 4, 6, 7, 8]))


def three_chows_and_pair():
    return (suit("BAMBOO", [1, 2, 3, 5, 5])
            + suit("CIRCLES", [4, 5, 6])
            + suit("CHARACTERS", [7, 8, 9]))


def test_ordinary_hand_requires_all_three_suits():
    hand = ordinary_hand()
    assert is_winning_hand(hand)
    missing = [tile.replace("CIRCLES", "CHARACTERS") for tile in hand]
    assert not is_winning_hand(missing)


def test_pung_without_terminal_or_honor_is_not_enough():
    hand = ["BAMBOO_2" if tile == "BAMBOO_1" else tile for tile in ordinary_hand()]
    assert not is_winning_hand(hand)


def test_dragon_pair_substitutes_for_pung_but_wind_pair_does_not():
    chows = (suit("BAMBOO", [1, 2, 3, 4, 5, 6])
             + suit("CIRCLES", [2, 3, 4]) + suit("CHARACTERS", [2, 3, 4]))
    assert is_winning_hand(chows + ["RED", "RED"])
    assert not is_winning_hand(chows + ["EAST", "EAST"])


def test_seven_pairs_exempts_pung_and_unique_wait_gets_single_multiplier():
    pairs = ["BAMBOO_1", "BAMBOO_2", "CIRCLES_2", "CIRCLES_3",
             "CHARACTERS_3", "CHARACTERS_4", "RED"]
    result = score_hand(pairs * 2, winning_tile="RED")
    assert result["seven_pairs"]
    assert result["total"] == 8
    assert not result["single_wait"]
    assert not result["all_pungs"]


def test_seven_pairs_still_needs_three_suits_and_terminal():
    assert not is_winning_hand(suit("BAMBOO", range(1, 8)) * 2)
    no_terminal = ["BAMBOO_2", "BAMBOO_3", "CIRCLES_2", "CIRCLES_3",
                   "CHARACTERS_2", "CHARACTERS_3", "CHARACTERS_4"] * 2
    assert not is_winning_hand(no_terminal)


def test_four_copies_count_as_two_pairs_for_luxury_seven_pairs():
    hand = ["RED"] * 4 + ["BAMBOO_1", "BAMBOO_5", "CIRCLES_2",
                          "CIRCLES_8", "CHARACTERS_3"] * 2
    result = score_hand(hand)
    assert result['seven_pairs'] and result['luxury_seven_pairs']
    assert {item['name_cn']: item['multiplier'] for item in result['breakdown']} == {'豪七对': 16}


def test_fixed_melds_are_not_recombined_with_hand():
    hand = ["BAMBOO_1", "BAMBOO_2", "BAMBOO_4", "BAMBOO_5", "BAMBOO_6",
            "CIRCLES_1", "CIRCLES_2", "CIRCLES_3", "CHARACTERS_1",
            "CHARACTERS_1", "CHARACTERS_1"]
    assert not is_winning_hand(hand, [["BAMBOO_3"] * 3])


def test_honor_egg_satisfies_pung_and_terminal_and_preserves_closed():
    hand = (suit("BAMBOO", [2, 3, 4, 5, 5])
            + suit("CIRCLES", [4, 5, 6]) + suit("CHARACTERS", [6, 7, 8]))
    result = score_hand(hand, eggs=[{"kind": "wind", "tiles": ["EAST", "SOUTH", "WEST"]}])
    assert result["total"] == 2


def test_wildcard_in_honor_egg_does_not_supply_bamboo_suit():
    hand = suit("CIRCLES", [1, 2, 3, 4, 5, 6]) + suit("CHARACTERS", [7, 8, 9]) + ["RED"] * 2
    assert not is_winning_hand(hand, eggs=[{"kind": "wind", "tiles": ["EAST", "SOUTH", "BAMBOO_1"]}])


@pytest.mark.parametrize("egg", [
    {"kind": "one", "tiles": ["BAMBOO_1", "CIRCLES_1", "CHARACTERS_1"]},
    {"kind": "nine", "tiles": ["BAMBOO_9", "CIRCLES_9", "CHARACTERS_9"]},
    {"kind": "wild", "tiles": ["BAMBOO_1"] * 3},
])
def test_terminal_and_wild_eggs_supply_all_qualifications(egg):
    hand = suit("CIRCLES", [2, 3, 4, 5, 5]) + suit("CHARACTERS", [2, 3, 4, 6, 7, 8])
    assert is_winning_hand(hand, eggs=[egg])


def test_supplemented_egg_still_occupies_only_one_meld():
    egg = {"kind": "wind", "tiles": ["EAST", "SOUTH", "WEST", "EAST", "NORTH"]}
    assert is_winning_hand(three_chows_and_pair(), eggs=[egg])


def test_invalid_egg_or_illegal_supplement_rejected():
    for tiles in (["EAST", "EAST", "WEST"], ["EAST", "SOUTH", "WEST", "RED"]):
        assert not is_winning_hand(three_chows_and_pair(), eggs=[{"kind": "wind", "tiles": tiles}])


def test_physical_tile_count_includes_supplements():
    egg = {"kind": "wind", "tiles": ["EAST", "SOUTH", "WEST", "EAST", "EAST", "EAST", "EAST"]}
    assert not is_winning_hand(three_chows_and_pair(), eggs=[egg])


def test_all_pungs_and_pair_wait_multiply_with_closed():
    hand = (suit("BAMBOO", [1, 1, 1, 2, 2, 2]) + ["CIRCLES_3"] * 3
            + ["CHARACTERS_4"] * 3 + ["RED"] * 2)
    result = score_hand(hand, winning_tile="RED")
    assert result["total"] == 16
    assert {item["name_cn"] for item in result["breakdown"]} == {"门前清", "单吊", "对对胡"}


def test_eggs_count_as_pungs_for_all_pungs_pattern():
    hand = ["BAMBOO_2"] * 3 + ["CIRCLES_3"] * 3 + ["CHARACTERS_4"] * 3 + ["RED"] * 2
    result = score_hand(hand, eggs=[{"kind": "wind", "tiles": ["EAST", "SOUTH", "WEST"]}])
    assert result["all_pungs"] and result["total"] == 8


def test_exposed_meld_breaks_closed_but_concealed_kong_preserves_it():
    hand = three_chows_and_pair()
    assert score_hand(hand, [["RED"] * 3])["total"] == 1
    assert score_hand(hand, [["RED"] * 4], concealed_kongs={0})["total"] == 2
    with pytest.raises(ValueError):
        score_hand(hand, [["RED"] * 3], concealed_kongs={0})


def test_single_wait_is_based_on_actual_winning_tile():
    assert score_hand(ordinary_hand(), winning_tile="BAMBOO_5")["total"] == 4
    assert score_hand(ordinary_hand(), winning_tile="CHARACTERS_8")["total"] == 2


def test_choose_best_legal_decomposition():
    hand = suit("BAMBOO", [1, 1, 1, 2, 2, 2, 3, 3, 3]) + ["CIRCLES_1"] * 3 + ["CHARACTERS_5"] * 2
    assert score_hand(hand, winning_tile="CHARACTERS_5")["total"] == 16


def test_waiting_tiles_uses_changchun_rules_and_physical_counts():
    hand = ordinary_hand()
    hand.remove("BAMBOO_5")
    assert "BAMBOO_5" in waiting_tiles(hand)
    assert waiting_tiles(hand + ["RED"]) == []
    assert not is_winning_hand(["BAMBOO_1"] * 5 + ordinary_hand()[5:])


def test_egg_options_allow_one_or_two_wildcards_and_deduplicate():
    options = egg_options(["RED", "BAMBOO_1", "BAMBOO_1", "RED"])
    assert options == [{"kind": "dragon", "tiles": ["BAMBOO_1", "BAMBOO_1", "RED"]}]
    assert {option["kind"] for option in egg_options(["BAMBOO_1"] * 3)} == {"wild"}
    assert egg_options(["EAST", "EAST", "SOUTH"]) == []


def test_wind_egg_can_use_any_three_of_four_winds():
    assert len(egg_options(["EAST", "SOUTH", "WEST", "NORTH"])) == 4


@pytest.mark.parametrize("kind,allowed,rejected", [
    ("wind", "NORTH", "RED"),
    ("dragon", "WHITE", "EAST"),
    ("one", "CHARACTERS_1", "CIRCLES_9"),
    ("nine", "BAMBOO_9", "CIRCLES_1"),
    ("wild", "RED", "BAMBOO_5"),
])
def test_supplement_types_and_wildcard(kind, allowed, rejected):
    egg = {"kind": kind}
    assert can_supplement(egg, allowed)
    assert can_supplement(egg, "BAMBOO_1")
    assert not can_supplement(egg, rejected)
    assert not can_supplement(egg, "FLOWER_1")
