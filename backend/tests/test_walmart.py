"""Reading a Walmart item number out of what the user pastes."""
import unittest

from app.services.walmart import packs_needed, parse_item_id, parse_package_size


class ParseItemIdTests(unittest.TestCase):
    def test_product_page_address(self):
        url = "https://www.walmart.com/ip/Great-Value-Whole-Vitamin-D-Milk-Gallon-Plastic-Jug-128-Fl-Oz/10450114"
        self.assertEqual(parse_item_id(url), "10450114")

    def test_address_with_query_string_and_trailing_slash(self):
        url = "https://www.walmart.com/ip/Some-Product/10450114/?classType=REGULAR&athbdg=L1200"
        self.assertEqual(parse_item_id(url), "10450114")

    def test_address_without_slug_or_scheme(self):
        self.assertEqual(parse_item_id("walmart.com/ip/10450114"), "10450114")

    def test_bare_item_number(self):
        self.assertEqual(parse_item_id("  10450114 "), "10450114")

    def test_blank_clears(self):
        self.assertIsNone(parse_item_id(""))
        self.assertIsNone(parse_item_id("   "))
        self.assertIsNone(parse_item_id(None))

    def test_rejects_other_sites_and_pages(self):
        for value in (
            "https://www.amazon.com/ip/Thing/10450114",
            "https://walmart.com.evil.example/ip/Thing/10450114",
            "https://www.walmart.com/search?q=milk",
            "https://www.walmart.com/browse/food/976759",
            "chicken thighs",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_item_id(value)


class PackageSizeTests(unittest.TestCase):
    def test_normalises_spelling_and_case(self):
        self.assertEqual(parse_package_size("16 OZ"), "16 oz")
        self.assertEqual(parse_package_size("1.5lbs"), "1.5 lb")
        self.assertEqual(parse_package_size("12 ct"), "12 count")
        self.assertEqual(parse_package_size("64 Fl Oz"), "64 fl oz")
        self.assertEqual(parse_package_size("1 Gallon"), "1 gal")
        self.assertEqual(parse_package_size("2 l"), "2 L")

    def test_blank_clears(self):
        self.assertIsNone(parse_package_size("  "))
        self.assertIsNone(parse_package_size(None))

    def test_rejects_what_it_cannot_read(self):
        for value in ("big bag", "lb", "0 lb", "1 lb tray", "-2 oz"):
            with self.assertRaises(ValueError, msg=value):
                parse_package_size(value)

    def test_packs_round_up(self):
        self.assertEqual(packs_needed("1 lb", 500, None), 2)
        self.assertEqual(packs_needed("1 lb", 453.6, None), 1)
        self.assertEqual(packs_needed("1 gal", 2000, None), 1)
        self.assertEqual(packs_needed("12 count", None, 13), 2)

    def test_unknown_when_it_does_not_measure_the_same_way(self):
        self.assertIsNone(packs_needed("12 count", 500, None))
        self.assertIsNone(packs_needed("1 lb", None, 3))
        self.assertIsNone(packs_needed(None, 500, None))
        self.assertIsNone(packs_needed("1 lb", 0, None))


if __name__ == "__main__":
    unittest.main()
