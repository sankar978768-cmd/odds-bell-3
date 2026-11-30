#!/usr/bin/env python3
"""
Cricket odds alarm.
Rings your phone (ntfy push) when your team's odds reach a target.

Example:
  python odds_alarm.py --team India --target 1.30 --key YOUR_ODDS_API_KEY --topic my-secret-topic-123

Setup:
  1. Free API key: https://the-odds-api.com  (prices come from Betfair Exchange)
  2. Install the ntfy app, subscribe to your own secret topic name (any random text).
  3. Run this script (Termux on Android, or any PC / server). No pip installs needed.
"""
import argparse, json, os, sys, time, urllib.error, urllib.parse, urllib.request

API = "https://api.the-odds-api.com/v4"
EXCHANGES = "betfair_ex_uk,betfair_ex_eu,betfair_ex_au"  # counts as 1 credit per call


def get(url):
    with urllib.request.urlopen(url, timeout=20) as r:
        return json.load(r), r.headers.get("x-requests-remaining")


def odds_for(key, sport):
    q = urllib.parse.urlencode({
        "apiKey": key, "bookmakers": EXCHANGES,
        "markets": "h2h", "oddsFormat": "decimal"})
    return get(f"{API}/sports/{sport}/odds?{q}")


def match_events(events, team):
    t = team.lower()
    found = [e for e in events if t in e["home_team"].lower() or t in e["away_team"].lower()]
    return sorted(found, key=lambda e: e["commence_time"])  # live match starts earliest


def discover_sport(key, team):
    """Find the cricket competition your team is playing in (listing sports is free)."""
    sports, _ = get(f"{API}/sports?apiKey={key}")
    for s in sports:
        if s["key"].startswith("cricket") and s.get("active"):
            events, _ = odds_for(key, s["key"])
            if match_events(events, team):
                return s["key"]
    return None


def read_price(event, team, side):
    """Best back price (highest) or lay price (lowest) across Betfair exchanges."""
    market = "h2h_lay" if side == "lay" else "h2h"
    prices = []
    for b in event.get("bookmakers", []):
        for m in b["markets"]:
            if m["key"] != market:
                continue
            for o in m["outcomes"]:
                if team.lower() in o["name"].lower():
                    prices.append(o["price"])
    if not prices:
        return None
    return min(prices) if side == "lay" else max(prices)


def notify(topic, title, msg):
    print(f"\a*** {title}: {msg}")
    if not topic:
        return
    req = urllib.request.Request(
        f"https://ntfy.sh/{topic}", data=msg.encode(),
        headers={"Title": title, "Priority": "5", "Tags": "rotating_light"})
    try:
        urllib.request.urlopen(req, timeout=15)
    except Exception as e:
        print("ntfy failed:", e)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--team", required=True, help="e.g. India")
    p.add_argument("--target", type=float, required=True, help="e.g. 1.30")
    p.add_argument("--key", default=os.getenv("ODDS_API_KEY"))
    p.add_argument("--topic", default=os.getenv("NTFY_TOPIC"))
    p.add_argument("--side", choices=["back", "lay"], default="back")
    p.add_argument("--every", type=int, default=300, help="seconds between checks (free plan: keep >= 300)")
    p.add_argument("--sport", help="skip auto-discovery, e.g. cricket_test_match")
    a = p.parse_args()
    if not a.key:
        sys.exit("Need --key (or ODDS_API_KEY).")

    sport = a.sport or discover_sport(a.key, a.team)
    if not sport:
        sys.exit(f"No active cricket match found for '{a.team}' on Betfair Exchange right now.")
    print(f"Watching {a.team} in {sport} | alert at {a.target} ({a.side}) | every {a.every}s")

    direction = None  # decided from the first price seen
    while True:
        try:
            events, left = odds_for(a.key, sport)
            ev = (match_events(events, a.team) or [None])[0]
            price = read_price(ev, a.team, a.side) if ev else None
        except urllib.error.HTTPError as e:
            print("API error", e.code, "(401 = bad key, 429 = quota/rate limit)")
            price, left = None, None
        except Exception as e:
            print("Network error:", e)
            price, left = None, None

        if price is not None:
            if direction is None:
                direction = "down" if price > a.target else "up"
            print(f"{time.strftime('%H:%M:%S')}  {a.team} {a.side} {price}  (waiting for {direction} to {a.target})  credits left: {left}")
            hit = price <= a.target if direction == "down" else price >= a.target
            if hit:
                for _ in range(3):  # repeat so you don't miss it
                    notify(a.topic, f"{a.team} odds {price}", f"{a.team} reached {price} (target {a.target})")
                    time.sleep(20)
                return
        else:
            print(time.strftime("%H:%M:%S"), "no price available (match not listed or market suspended)")
        time.sleep(a.every)


if __name__ == "__main__":
    main()
