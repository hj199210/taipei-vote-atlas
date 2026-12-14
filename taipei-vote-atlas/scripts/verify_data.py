#!/usr/bin/env python3
"""Verify that the committed site, both CSV exports and station totals agree."""

from collections import defaultdict
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from update_data import BOUNDARY_ALIASES, DATA, geometry_lookup, require, totals, write_outputs


def main():
    result = json.loads((DATA / "results.json").read_bytes())
    stations = json.loads((DATA / "stations.json").read_bytes())
    villages = result["villages"]
    districts = result["districts"]
    candidates = result["candidates"]
    city = result["city"]
    boundaries = geometry_lookup(DATA / "villages.geojson")
    require(len(districts) == 12 and len(candidates) == 6, "行政區或候選人數量異常")
    require(set(boundaries.values()) == set(villages), "開票資料與地圖里代碼不一致")
    require(len({row["number"] for row in stations}) == city["stations"] == len(stations), "投開票所遺漏或重複")

    per_village = defaultdict(list)
    per_district = defaultdict(list)
    for row in stations:
        votes = row["votes"]
        require(len(votes) == len(candidates) and all(type(n) is int and n >= 0 for n in votes), f"投開票所票數異常：{row['number']}")
        require(villages[row["village"]]["district"] == row["district"], f"投開票所行政區不符：{row['number']}")
        per_village[row["village"]].append(votes)
        per_district[row["district"]].append(votes)

    for code, row in villages.items():
        district = districts[row["district"]]["name"]
        boundary_name = BOUNDARY_ALIASES.get((district, row["name"]), row["name"])
        require(boundaries[district, boundary_name] == code, f"里名、行政區與里碼不符：{code}")
        require(row["votes"] == totals(per_village[code]) and row["stations"] == len(per_village[code]), f"里級加總不符：{code}")

    for code, row in districts.items():
        require(row["votes"] == totals(per_district[code]) and row["stations"] == len(per_district[code]), f"行政區加總不符：{code}")
    require(city["votes"] == totals(row["votes"] for row in districts.values()), "全市加總不符")

    with TemporaryDirectory() as temporary:
        path = Path(temporary)
        write_outputs(path, result, stations)
        for name in ("villages.csv", "stations.csv"):
            require((path / name).read_bytes() == (DATA / name).read_bytes(), f"CSV 與站內票數不符：{name}")
    print(f"已確認 {len(districts)} 區、{len(villages)} 里、{len(stations)} 所、{sum(city['votes']):,} 張有效票。")


if __name__ == "__main__":
    main()
