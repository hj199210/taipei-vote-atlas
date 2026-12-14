#!/usr/bin/env python3
"""Regenerate the Taipei mayor dataset from the official CEC and city sources."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from time import sleep
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "dist/data"
CEC = "https://vote.cec.gov.tw/2026-local/zh-TW/"
TREE = "../assets/def/tree-compiled.2026-local.min.json"
OFFICIAL = "https://info.cec.gov.tw/vote2026/static/json/tbox/63000/"
BOUNDARIES = "https://data.taipei/api/frontstage/tpeod/dataset/resource.download?rid=145e30da-58f3-45db-a125-8adc3fde2620"
# The city's shapefile has this alternate glyph for the CEC's Wanhua village name.
BOUNDARY_ALIASES = {("萬華區", "糖廍里"): "糖蔀里"}
EXPECTED_VILLAGES = 456


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fetch(url, destination):
    if destination.exists():
        return destination.read_bytes()
    for attempt in range(4):
        try:
            with urlopen(url, timeout=25) as response:
                content = response.read()
            destination.parent.mkdir(parents=True, exist_ok=True)
            temporary = destination.with_suffix(destination.suffix + ".part")
            temporary.write_bytes(content)
            temporary.replace(destination)
            return content
        except OSError:
            if attempt == 3:
                raise
            sleep(1 + attempt)


class ResultTable(HTMLParser):
    """Read candidate rows from the results fragment, excluding footer tables."""

    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.in_body = False
        self.cell = None
        self.rows = []
        self.feed(source)

    def handle_starttag(self, tag, attrs):
        if tag == "tbody":
            self.in_body = True
        if self.in_body and tag == "tr":
            self.rows.append([])
        if self.in_body and tag == "td":
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.rows[-1].append(" ".join("".join(self.cell).split()))
            self.cell = None
        if tag == "tbody":
            self.in_body = False


def parse_result(raw, label):
    source = raw.decode("utf-8-sig")
    lines = ResultTable(source).rows
    require(lines and all(len(row) == 7 for row in lines), f"結果欄位異常：{label}")
    rows = {
        int(number): {"number": int(number), "name": name, "party": party,
                      "votes": int(votes.replace(",", "")), "elected": mark == "◎"}
        for mark, number, name, _, votes, _, party in lines
    }
    counts = re.search(r"已送投票所數/總投票所數:\s*(\d+)\s*/\s*(\d+)", source)
    timestamp = re.search(r"資料時間:\s*(?:&nbsp;)?\s*([\d/]+\s+[\d:]+)", source)
    require(counts and timestamp and len(lines) == len(rows), f"結果缺少時間、所數或號次重複：{label}")
    reported, total = (int(n) for n in counts.groups())
    require(reported == total and reported > 0, f"開票尚未完整：{label} {reported}/{total}")
    return rows, total, timestamp.group(1)


def refresh_boundaries(cache, output):
    archive = cache / "geometry.zip"
    fetch(BOUNDARIES, archive)
    with TemporaryDirectory() as directory, ZipFile(archive) as zipped:
        # Use known shapefile components, with no archive paths written to disk.
        for suffix in ("shp", "shx", "dbf", "prj", "cpg"):
            file = next(name for name in zipped.namelist() if name.lower().endswith(f".{suffix}"))
            (Path(directory) / f"villages.{suffix}").write_bytes(zipped.read(file))
        source = Path(directory) / "villages.shp"
        subprocess.run([
            "ogr2ogr", "-f", "GeoJSON", "-t_srs", "EPSG:4326", "-nln", "villages",
            "-lco", "RFC7946=YES", "-lco", "COORDINATE_PRECISION=6",
            "-select", "CPTVID,TNAME,VNAME", str(output / "villages.geojson"), str(source)
        ], check=True)
    path = output / "villages.geojson"
    collection = json.loads(path.read_bytes())
    for feature in collection["features"]:
        geometry = feature["geometry"]
        if geometry["type"] == "GeometryCollection":
            # Some official shapes include zero-area line remnants beside their polygons.
            polygons = []
            for part in geometry["geometries"]:
                if part["type"] == "Polygon":
                    polygons.append(part["coordinates"])
                if part["type"] == "MultiPolygon":
                    polygons.extend(part["coordinates"])
            require(polygons, f"里界沒有面：{feature['properties']['CPTVID']}")
            feature["geometry"] = {"type": "MultiPolygon", "coordinates": polygons}
    path.write_text(json.dumps(collection, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return output / "villages.geojson"


def geometry_lookup(path):
    features = json.loads(path.read_bytes())["features"]
    lookup = {}
    ids = set()
    for feature in features:
        item = feature["properties"]
        code = item["CPTVID"]
        key = (item["TNAME"], item["VNAME"])
        require(code not in ids and key not in lookup, f"重複里界：{code} {key}")
        require(feature["geometry"]["type"] in {"Polygon", "MultiPolygon"}, f"里界格式錯誤：{code}")
        lookup[key] = code
        ids.add(code)
    require(len(ids) == EXPECTED_VILLAGES, f"里界數量異常：{len(ids)}")
    return lookup


def district_catalog(tree, boundary):
    taipei = next(row for row in tree.values() if isinstance(row, dict) and row.get("zh") == "臺北市")
    districts = {}
    village_codes = {}
    for key in taipei["next"]:
        _, district, district_name, _, villages = tree[key]
        districts[district] = district_name
        for village in villages:
            _, code, name, _ = tree[village]
            boundary_name = BOUNDARY_ALIASES.get((district_name, name), name)
            village_codes[district, code] = (boundary[district_name, boundary_name], name)
    require(len(village_codes) == len(boundary) and len({v[0] for v in village_codes.values()}) == len(boundary), "中選會里代碼與臺北市里界並非一對一")
    return districts, village_codes


def station_catalog(documents, villages):
    scopes = defaultdict(set)
    stations = {}
    for group, document in documents.items():
        for district in document["depts"]:
            code = district["deptCode"]
            for village in district["lis"]:
                village_id, name = villages[code, village["liCode"]]
                require(name == village["liName"], f"選務資料里名不一致：{name}／{village['liName']}")
                for record in village["tboxs"]:
                    number = record["tboxNo"].zfill(4)
                    label = (code, village_id)
                    # Cross-village offices flagged specifically for an Indigenous council race
                    # do not redirect mayor votes. Keep ordinary Indigenous scopes as a cross-check.
                    if "議員" not in record["ScopeLiName"]:
                        scopes[number].add(label)
                    if group == "01":
                        require(number not in stations, f"一般選舉人投開票所重複：{number}")
                        stations[number] = (
                            label, record["tboxName"], record["addr"], record["neighbor"]
                        )
    for number, station in stations.items():
        require(scopes[number] == {station[0]}, f"投開票所有多個市長選舉所屬里，需確認官方拆票：{number}")
    require(set(stations) == set(scopes), "投開票所名冊涵蓋範圍不一致")
    return stations


def results_path(district="000", station="0000"):
    return f"TC/6300000{district}000{station}.html"


def vote_vector(candidate_rows, numbers, candidates):
    require(set(candidate_rows) == set(numbers), "候選人名冊號次不符")
    for n in numbers:
        require(candidate_rows[n]["name"] == candidates[n]["name"], f"候選人姓名不符：{n}")
        require(candidate_rows[n]["party"] == candidates[n]["party"], f"候選人政黨不符：{n}")
    return [candidate_rows[n]["votes"] for n in numbers]


def totals(vectors):
    return [sum(column) for column in zip(*vectors, strict=True)]


def build(cache, output, boundary, workers):
    def result_file(path):
        return fetch(CEC + path, cache / path)

    tree = json.loads(fetch(CEC + TREE, cache / "tree.json"))
    districts, villages = district_catalog(tree, geometry_lookup(boundary))
    documents = {group: json.loads(fetch(f"{OFFICIAL}{group}63000.json", cache / f"tbox-{group}.json"))
                 for group in ("01", "02", "03")}
    stations = station_catalog(documents, villages)
    city_path = results_path()
    candidates, count, updated = parse_result(result_file(city_path), "臺北市")
    numbers = sorted(candidates)
    city_votes = vote_vector(candidates, numbers, candidates)

    def official_district(district):
        path = results_path(district)
        rows, reported, timestamp = parse_result(result_file(path), districts[district])
        index_path = path.removesuffix(".html") + "_PS.json"
        index = [str(n).zfill(4) for n in json.loads(result_file(index_path))]
        require(len(index) == len(set(index)) == reported and timestamp == updated, f"行政區開票清單不一致：{district}")
        return index, vote_vector(rows, numbers, candidates)

    def station_result(task):
        district, number = task
        label, name, address, neighborhood = stations[number]
        require(label[0] == district, f"投開票所行政區不一致：{number}")
        path = results_path(district, number)
        rows, reported, timestamp = parse_result(result_file(path), number)
        require(reported == 1 and timestamp == updated, f"逐所開票頁版本不一致：{number}")
        return {"number": number, "village": label[1], "district": district, "name": name,
                "address": address, "neighborhood": neighborhood,
                "votes": vote_vector(rows, numbers, candidates), "source": CEC + path}

    with ThreadPoolExecutor(max_workers=workers) as pool:
        indexes = dict(zip(districts, pool.map(official_district, districts), strict=True))
        tasks = [(district, number) for district, (index, _) in indexes.items() for number in index]
        require(count == len(tasks) == len(stations) and {number for _, number in tasks} == set(stations), "全市投開票所名冊與開票清單不一致")
        station_rows = sorted(pool.map(station_result, tasks), key=lambda row: row["number"])

    per_village = defaultdict(list)
    per_district = defaultdict(list)
    for station in station_rows:
        per_village[station["village"]].append(station["votes"])
        per_district[station["district"]].append(station["votes"])

    output_villages = {}
    for (district, _), (village_id, name) in villages.items():
        ballots = per_village[village_id]
        require(ballots, f"里缺少投開票所：{districts[district]}{name}")
        output_villages[village_id] = {"name": name, "district": district, "votes": totals(ballots), "stations": len(ballots)}

    district_rows = {}
    for district, (index, official_votes) in indexes.items():
        require(official_votes == totals(per_district[district]), f"行政區逐所加總與官方票數不同：{districts[district]}")
        district_rows[district] = {"name": districts[district], "votes": official_votes, "stations": len(index)}

    require(city_votes == totals(row["votes"] for row in district_rows.values()), "全市逐區加總與官方票數不同")
    require(city_votes == totals(row["votes"] for row in output_villages.values()), "全市逐里加總與官方票數不同")
    result = {
        "electionDate": "2026-11-28", "updated": updated, "timezone": "Asia/Taipei",
        "source": CEC + city_path,
        "candidates": [{k: c[k] for k in ("number", "name", "party", "elected")}
                       for c in (candidates[n] for n in numbers)],
        "city": {"votes": city_votes, "stations": count},
        "districts": district_rows, "villages": output_villages
    }
    write_outputs(output, result, station_rows)
    print(f"已核對 {len(districts)} 區、{len(output_villages)} 里、{count} 所、{len(numbers)} 位候選人；有效票 {sum(city_votes):,}。")


def write_outputs(output, result, stations):
    for name, content in (("results.json", result), ("stations.json", stations)):
        (output / name).write_text(json.dumps(content, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    candidates = [f"{c['number']}號{c['name']}" for c in result["candidates"]]
    for label, source in (("villages", result["villages"].items()),
                          ("stations", ((row["village"], row) for row in stations))):
        with (output / f"{label}.csv").open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.writer(file)
            geography = ["行政區", "里", "里代碼"]
            detail = ["投開票所數"] if label == "villages" else ["投開票所", "設置地點", "地址", "里鄰別", "中選會來源"]
            writer.writerow(geography + detail + candidates + ["有效票"])
            for village_id, row in source:
                district = result["districts"][row["district"]]["name"]
                places = [district, result["villages"][village_id]["name"], village_id]
                fields = [row["stations"]] if label == "villages" else [row[k] for k in ("number", "name", "address", "neighborhood", "source")]
                writer.writerow(places + fields + row["votes"] + [sum(row["votes"])])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, help="重用已下載的原始檔，省略時每次重新擷取")
    parser.add_argument("--refresh-boundaries", action="store_true", help="下載並轉換臺北市里界，需安裝 GDAL")
    parser.add_argument("--workers", type=int, default=8, help="下載並行數")
    args = parser.parse_args()
    DATA.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory() as temporary, TemporaryDirectory(dir=DATA) as staging:
        output = Path(staging)
        cache = args.cache_dir or Path(temporary)
        boundary = refresh_boundaries(cache, output) if args.refresh_boundaries else DATA / "villages.geojson"
        build(cache, output, boundary, args.workers)
        for item in output.iterdir():
            shutil.move(item, DATA / item.name)


if __name__ == "__main__":
    main()
