#!/usr/bin/env python3
"""ดึงราคา + ข่าว แล้วคำนวณสัญญาณทางเทคนิค เขียนไฟล์ JSON ให้หน้าเว็บ

ใช้: python3 scripts/build_data.py [--out site/data] [--prev https://.../data]
  --prev  URL ของข้อมูลรอบก่อน (ใช้แทนเมื่อดึงราคาตัวไหนไม่สำเร็จ)
ใช้แค่ไลบรารีมาตรฐานของ Python 3.9+
"""
import argparse
import datetime as dt
import html
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import indicators as ta  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BKK = dt.timezone(dt.timedelta(hours=7))
# หมายเหตุ: Yahoo ตอบ 429 ถ้า User-Agent เหมือนเบราว์เซอร์เต็มรูปแบบ จึงใช้ค่าสั้น ๆ
UA = {"User-Agent": "Mozilla/5.0", "Accept-Language": "th,en;q=0.8"}
HISTORY_BARS = 260          # จำนวนแท่งที่ส่งไปวาดกราฟ (~1 ปี)
GOLD_BAHT_FACTOR = 15.244 / 31.1035 * 0.965   # 1 บาททองคำ 96.5% เทียบ 1 ออนซ์
# ราคาทองตามประกาศสมาคมค้าทองคำ: เว็บสมาคมฯ ไม่ให้เซิร์ฟเวอร์ GitHub ดึงข้อมูล (403)
# จึงใช้ thai-gold-api (https://github.com/max180643/thai-gold-api) ซึ่งดึงต่อจากเว็บสมาคมฯ เป็นหลัก
GTA_TP_API = "https://api.chnwt.dev/thai-gold-api/latest"
GTA_URL = "https://classic.goldtraders.or.th/"  # สำรอง: เว็บสมาคมฯ โดยตรง (ใช้ได้เมื่อรันบนเครื่องทั่วไป)


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def http_get(url, timeout=25, tries=3):
    err = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(1.5 * (i + 1))
    raise err


# ---------------------------------------------------------------- ราคา

def fetch_chart(symbol, hourly=False):
    q = "range=2y&interval=1h" if hourly else "range=2y&interval=1d"
    err, res = None, None
    for host in ("query1", "query2"):
        url = (f"https://{host}.finance.yahoo.com/v8/finance/chart/"
               f"{urllib.parse.quote(symbol)}?{q}&includePrePost=false")
        try:
            res = json.loads(http_get(url))["chart"]["result"][0]
            break
        except Exception as e:  # noqa: BLE001
            err = e
    if res is None:
        raise err
    meta = res["meta"]
    ts = res.get("timestamp") or []
    qd = res["indicators"]["quote"][0]
    off = meta.get("gmtoffset") or 0
    days = {}
    for i, t in enumerate(ts):
        c = qd["close"][i]
        if c is None:
            continue
        o, h, l, v = qd["open"][i], qd["high"][i], qd["low"][i], qd["volume"][i]
        o = c if o is None else o
        h = max(c, o) if h is None else h
        l = min(c, o) if l is None else l
        day = dt.datetime.fromtimestamp(t + off, dt.timezone.utc).date().isoformat()
        if day in days and hourly:          # รวมแท่งรายชั่วโมงเป็นรายวัน
            r = days[day]
            r[2], r[3], r[4], r[5] = max(r[2], h), min(r[3], l), c, r[5] + (v or 0)
        else:
            days[day] = [day, o, h, l, c, v or 0]
    rows = [days[k] for k in sorted(days)]
    # ใช้ราคาตลาดล่าสุดแทนราคาปิดของแท่งสุดท้าย (แม่นยำกว่าสำหรับข้อมูลรายชั่วโมง)
    # และเติมแท่งของวันล่าสุด ถ้า Yahoo ยังไม่ใส่ราคาปิดในข้อมูลรายวัน (พบบ่อยกับหุ้นไทย .BK)
    p, pt = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    if rows and p and pt:
        d = dt.datetime.fromtimestamp(pt + off, dt.timezone.utc).date().isoformat()
        hi = meta.get("regularMarketDayHigh") or p
        lo = meta.get("regularMarketDayLow") or p
        vol = meta.get("regularMarketVolume") or 0
        if d == rows[-1][0]:
            r = rows[-1]
            r[4], r[2], r[3] = p, max(r[2], p), min(r[3], p)
            r[5] = max(r[5], vol)
        elif d > rows[-1][0]:
            o = next((qd["open"][i] for i in range(len(ts) - 1, -1, -1)
                      if qd["open"][i] is not None and
                      dt.datetime.fromtimestamp(ts[i] + off, dt.timezone.utc).date().isoformat() == d),
                     rows[-1][4])
            rows.append([d, o, max(hi, p, o), min(lo, p, o), p, vol])
    return meta, rows


def fetch_gta():
    """ราคาทองคำตามประกาศสมาคมค้าทองคำ (ทองคำแท่ง/รูปพรรณ 96.5% รับซื้อ/ขายออก)"""
    try:
        return fetch_gta_tp()
    except Exception as e:  # noqa: BLE001
        log("thai-gold-api ใช้ไม่ได้ ลองเว็บสมาคมฯ โดยตรง:", e)
        return fetch_gta_html()


def _gta_finish(out):
    if not (1000 < out["bar_sell"] < 1_000_000):
        raise ValueError(f"ราคาผิดปกติ: {out['bar_sell']}")
    # "10/12/2569 เวลา 10:02 น. (ครั้งที่ 5)" -> เวลา ISO + ครั้งที่
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})\D+(\d{1,2}):(\d{2})", out["as_of"])
    if m:
        d, mo, y, hh, mi = map(int, m.groups())
        out["time"] = dt.datetime(y - 543, mo, d, hh, mi, tzinfo=BKK).isoformat()
    r = re.search(r"ครั้งที่\s*(\d+)", out["as_of"])
    if r:
        out["round"] = int(r.group(1))
    return out


def fetch_gta_tp():
    j = json.loads(http_get(GTA_TP_API))
    if j.get("status") != "success":
        raise ValueError(f"thai-gold-api ตอบสถานะ {j.get('status')}")
    r = j["response"]
    num = lambda t: float(str(t).replace(",", ""))  # noqa: E731
    return _gta_finish({
        "bar_buy": num(r["price"]["gold_bar"]["buy"]), "bar_sell": num(r["price"]["gold_bar"]["sell"]),
        "orn_buy": num(r["price"]["gold"]["buy"]), "orn_sell": num(r["price"]["gold"]["sell"]),
        "as_of": " ".join(f"{r['update_date']} {r['update_time']}".split()),
        "url": "https://www.goldtraders.or.th/", "via": "thai-gold-api"})


def fetch_gta_html():
    page = http_get(GTA_URL).decode("utf-8", "replace")

    def lab(name):
        m = re.search(r'id="DetailPlace_uc_goldprices1_lbl%s"[^>]*>(.*?)</' % name, page, re.S)
        if not m:
            raise ValueError(f"ไม่พบช่อง {name} ในหน้าเว็บสมาคมฯ")
        return " ".join(re.sub(r"<[^>]+>", " ", html.unescape(m.group(1))).split())

    num = lambda t: float(t.replace(",", ""))  # noqa: E731
    out = {"bar_buy": num(lab("BLBuy")), "bar_sell": num(lab("BLSell")),
           "orn_buy": num(lab("OMBuy")), "orn_sell": num(lab("OMSell")),
           "as_of": lab("AsTime"), "url": "https://www.goldtraders.or.th/", "via": "goldtraders.or.th"}
    return _gta_finish(out)


# ---------------------------------------------------------------- ตัวช่วย

def dp_for(price):
    if price is None:
        return 2
    a = abs(price)
    return 2 if a >= 10 else 3 if a >= 1 else 5


def rnd(v, dp):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    r = round(v, dp)
    return 0.0 if r == 0 else r


def fmt(v, dp=2):
    return f"{v:,.{dp}f}"


def pct(a, b):
    if a is None or b in (None, 0):
        return None
    return (a / b - 1) * 100


def clamp(v, lo=-100, hi=100):
    return max(lo, min(hi, v))


def label_for(score):
    if score >= 50:
        return "ซื้อ", "buy"
    if score >= 20:
        return "ทยอยสะสม", "accum"
    if score > -20:
        return "ถือ / รอดู", "hold"
    if score > -50:
        return "ระวัง / ลดน้ำหนัก", "reduce"
    return "ขาย / หลีกเลี่ยง", "sell"


# ---------------------------------------------------------------- วิเคราะห์

def analyze(rows):
    d = [r[0] for r in rows]
    o = [r[1] for r in rows]
    h = [r[2] for r in rows]
    l = [r[3] for r in rows]
    c = [r[4] for r in rows]
    v = [r[5] for r in rows]
    S = {
        "sma20": ta.sma(c, 20), "sma50": ta.sma(c, 50), "sma200": ta.sma(c, 200),
        "ema10": ta.ema(c, 10), "ema20": ta.ema(c, 20), "rsi": ta.rsi(c, 14),
    }
    S["macd"], S["sig"], S["hist"] = ta.macd(c)
    _, S["bbu"], S["bbl"] = ta.bollinger(c)
    S["k"], S["d"] = ta.stochastic(h, l, c)
    S["atr"], S["adx"], S["pdi"], S["mdi"] = ta.atr_adx(h, l, c)
    S["vavg"] = ta.sma([float(x) for x in v], 20)
    return dict(d=d, o=o, h=h, l=l, c=c, v=v, S=S)


def returns(c):
    def r(n):
        return pct(c[-1], c[-1 - n]) if len(c) > n else None
    return {"d1": r(1), "w1": r(5), "m1": r(21), "m3": r(63), "m6": r(126), "y1": r(252)}


def short_signal(A):
    S, c = A["S"], A["c"]
    L = ta.last
    price = c[-1]
    pts, why = 0.0, []

    def add(p, text):
        nonlocal pts
        pts += p
        why.append({"t": text, "s": (p > 0) - (p < 0)})

    r, r1 = L(S["rsi"]), L(S["rsi"], 1)
    if r is not None:
        if r > 75:
            add(-1.5, f"RSI {r:.0f} ซื้อมากเกินไป (Overbought) เสี่ยงย่อตัว")
        elif r > 70:
            add(-0.5, f"RSI {r:.0f} เข้าเขต Overbought")
        elif r >= 55:
            add(1, f"RSI {r:.0f} โมเมนตัมเป็นบวก")
        elif r >= 45:
            add(0, f"RSI {r:.0f} เป็นกลาง")
        elif r >= 30:
            add(-0.5, f"RSI {r:.0f} โมเมนตัมอ่อนแรง")
        else:
            rising = r1 is not None and r > r1
            add(1 if rising else 0.5,
                f"RSI {r:.0f} ขายมากเกินไป (Oversold)" + (" และเริ่มฟื้น" if rising else " ลุ้นรีบาวด์"))

    cx, ago = ta.cross_within(S["macd"], S["sig"], 3)
    hist, hist1 = L(S["hist"]), L(S["hist"], 1)
    when = lambda n: "วันนี้" if n == 0 else f"{n} วันก่อน"  # noqa: E731
    if cx == 1:
        add(2, f"MACD ตัดขึ้นเหนือเส้นสัญญาณ ({when(ago)})")
    elif cx == -1:
        add(-2, f"MACD ตัดลงใต้เส้นสัญญาณ ({when(ago)})")
    elif hist is not None and hist1 is not None:
        if hist > 0:
            add(1.5 if hist >= hist1 else 0.5,
                "MACD Histogram บวก" + (" และขยายตัว" if hist >= hist1 else " แต่เริ่มแผ่ว"))
        else:
            add(-1.5 if hist <= hist1 else -0.5,
                "MACD Histogram ลบ" + (" และแย่ลง" if hist <= hist1 else " แต่เริ่มดีขึ้น"))

    e20, e20p = L(S["ema20"]), L(S["ema20"], 3)
    if e20 is not None and e20p is not None:
        up = e20 > e20p
        if price > e20:
            add(1 if up else 0.5, "ราคายืนเหนือ EMA20" + (" ที่ชี้ขึ้น" if up else ""))
        else:
            add(-1 if not up else -0.5, "ราคาอยู่ใต้ EMA20" + (" ที่ชี้ลง" if not up else ""))

    k, dd = S["k"], S["d"]
    kv = L(k)
    sx, sago = ta.cross_within(k, dd, 2)
    if kv is not None:
        if sx == 1 and kv < 30:
            add(1.5, f"Stochastic ตัดขึ้นในโซนต่ำ ({kv:.0f})")
        elif sx == -1 and kv > 70:
            add(-1.5, f"Stochastic ตัดลงในโซนสูง ({kv:.0f})")
        elif kv > 80:
            add(-0.5, f"Stochastic {kv:.0f} อยู่โซนสูง")
        elif kv < 20:
            add(0.5, f"Stochastic {kv:.0f} อยู่โซนต่ำ")

    bu, bl = L(S["bbu"]), L(S["bbl"])
    if bu is not None and bl is not None and bu > bl:
        pb = (price - bl) / (bu - bl)
        if pb > 1:
            add(-0.5, "ราคาทะลุกรอบบน Bollinger (แรงแต่ตึงตัว)")
        elif pb < 0:
            add(0.5, "ราคาหลุดกรอบล่าง Bollinger (มีโอกาสเด้ง)")

    atr = L(S["atr"])
    if atr and len(c) > 6:
        z = (price - c[-6]) / (atr * math.sqrt(5))
        ch5 = pct(price, c[-6])
        if z > 1:
            add(1, f"5 วันล่าสุดขึ้นแรง {ch5:+.1f}%")
        elif z < -1:
            add(-1, f"5 วันล่าสุดลงแรง {ch5:+.1f}%")

    va = L(S["vavg"])
    if va and va > 0 and A["v"][-1] > 1.5 * va and len(c) > 1:
        ratio = A["v"][-1] / va
        if price > c[-2]:
            add(0.5, f"วอลุ่มหนุนขาขึ้น ({ratio:.1f} เท่าของค่าเฉลี่ย)")
        elif price < c[-2]:
            add(-0.5, f"วอลุ่มขายหนาแน่น ({ratio:.1f} เท่าของค่าเฉลี่ย)")

    score = clamp(round(pts / 6 * 100))
    lab, key = label_for(score)
    return {"score": score, "label": lab, "key": key, "reasons": why}


def mid_signal(A):
    S, c, h, l = A["S"], A["c"], A["h"], A["l"]
    L = ta.last
    price = c[-1]
    pts, why = 0.0, []

    def add(p, text):
        nonlocal pts
        pts += p
        why.append({"t": text, "s": (p > 0) - (p < 0)})

    s50, s200 = L(S["sma50"]), L(S["sma200"])
    if s200 is not None:
        if price > s200:
            add(1.5, f"ราคาอยู่เหนือ SMA200 ({pct(price, s200):+.1f}%) แนวโน้มหลักเป็นขาขึ้น")
        else:
            add(-1.5, f"ราคาอยู่ใต้ SMA200 ({pct(price, s200):+.1f}%) แนวโน้มหลักเป็นขาลง")
    gx, gago = ta.cross_within(S["sma50"], S["sma200"], 10)
    if gx == 1:
        add(2, f"Golden Cross: SMA50 ตัดขึ้น SMA200 ({'วันนี้' if gago == 0 else f'{gago} วันก่อน'})")
    elif gx == -1:
        add(-2, f"Death Cross: SMA50 ตัดลง SMA200 ({'วันนี้' if gago == 0 else f'{gago} วันก่อน'})")
    elif s50 is not None and s200 is not None:
        if s50 > s200:
            add(1, "SMA50 อยู่เหนือ SMA200 (โครงสร้างขาขึ้น)")
        else:
            add(-1, "SMA50 อยู่ใต้ SMA200 (โครงสร้างขาลง)")
    if s50 is not None:
        add(1 if price > s50 else -1,
            ("ราคายืนเหนือ" if price > s50 else "ราคาอยู่ใต้") + f" SMA50 ({pct(price, s50):+.1f}%)")
        s50p = L(S["sma50"], 20)
        if s50p:
            slope = pct(s50, s50p)
            if slope > 1:
                add(1, f"SMA50 ชี้ขึ้น ({slope:+.1f}% ใน 20 วัน)")
            elif slope < -1:
                add(-1, f"SMA50 ชี้ลง ({slope:+.1f}% ใน 20 วัน)")
    adx, pdi, mdi = L(S["adx"]), L(S["pdi"]), L(S["mdi"])
    if adx is not None:
        if adx >= 25:
            if pdi > mdi:
                add(1, f"ADX {adx:.0f} เทรนด์ขาขึ้นแข็งแรง")
            else:
                add(-1, f"ADX {adx:.0f} เทรนด์ขาลงแข็งแรง")
        elif adx < 20:
            add(0, f"ADX {adx:.0f} ไม่มีเทรนด์ชัด (Sideway)")
    if len(c) > 63:
        r3 = pct(price, c[-64])
        if r3 > 10:
            add(1, f"ผลตอบแทน 3 เดือน {r3:+.1f}%")
        elif r3 < -10:
            add(-1, f"ผลตอบแทน 3 เดือน {r3:+.1f}%")
    hi52, lo52 = max(h[-252:]), min(l[-252:])
    if hi52 > 0 and price >= hi52 * 0.97:
        add(0.5, "ใกล้จุดสูงสุดรอบ 52 สัปดาห์")
    elif lo52 > 0 and price <= lo52 * 1.03:
        add(-0.5, "ใกล้จุดต่ำสุดรอบ 52 สัปดาห์")

    score = clamp(round(pts / 6.5 * 100))
    lab, key = label_for(score)
    return {"score": score, "label": lab, "key": key, "reasons": why}


def events(A):
    """สัญญาณเด่นที่เพิ่งเกิด (1–3 วันล่าสุด) ใช้แสดงหน้าสรุป"""
    S, c, h, l = A["S"], A["c"], A["h"], A["l"]
    L = ta.last
    out = []
    price = c[-1]
    gx, ago = ta.cross_within(S["sma50"], S["sma200"], 3)
    if gx:
        out.append({"t": "Golden Cross (SMA50 ตัดขึ้น SMA200)" if gx > 0 else "Death Cross (SMA50 ตัดลง SMA200)",
                    "s": gx, "w": 5})
    mx, ago = ta.cross_within(S["macd"], S["sig"], 2)
    if mx:
        out.append({"t": "MACD ตัดขึ้นเส้นสัญญาณ" if mx > 0 else "MACD ตัดลงเส้นสัญญาณ", "s": mx, "w": 3})
    s200 = S["sma200"]
    px, ago = ta.cross_within(c, s200, 2)
    if px:
        out.append({"t": "ราคาทะลุขึ้นเหนือ SMA200" if px > 0 else "ราคาหลุดลงใต้ SMA200", "s": px, "w": 4})
    if len(c) > 252:
        if price >= max(h[-252:-1]):
            out.append({"t": "ทำจุดสูงสุดใหม่รอบ 52 สัปดาห์", "s": 1, "w": 4})
        elif price <= min(l[-252:-1]):
            out.append({"t": "ทำจุดต่ำสุดใหม่รอบ 52 สัปดาห์", "s": -1, "w": 4})
    r, r1 = L(S["rsi"]), L(S["rsi"], 1)
    if r is not None and r1 is not None:
        if r1 < 30 <= r:
            out.append({"t": "RSI ฟื้นขึ้นจากโซน Oversold", "s": 1, "w": 3})
        elif r1 > 70 >= r:
            out.append({"t": "RSI หลุดลงจากโซน Overbought", "s": -1, "w": 3})
        elif r < 25:
            out.append({"t": f"RSI {r:.0f} Oversold รุนแรง", "s": 0, "w": 2})
        elif r > 80:
            out.append({"t": f"RSI {r:.0f} Overbought รุนแรง", "s": 0, "w": 2})
    atr, va = L(S["atr"]), L(S["vavg"])
    if atr and len(c) > 1:
        move = price - c[-2]
        if abs(move) > 2 * atr:
            out.append({"t": f"เคลื่อนไหวแรงผิดปกติ {pct(price, c[-2]):+.1f}% (มากกว่า 2×ATR)",
                        "s": 1 if move > 0 else -1, "w": 3})
    if va and va > 0 and A["v"][-1] > 2 * va:
        out.append({"t": f"วอลุ่มสูงผิดปกติ {A['v'][-1] / va:.1f} เท่า", "s": 0, "w": 2})
    return out


def levels(A, dp):
    S, c, h, l = A["S"], A["c"], A["h"], A["l"]
    L = ta.last
    price = c[-1]
    atr = L(S["atr"]) or price * 0.02
    H, Lo, C = h[-1], l[-1], c[-1]
    P = (H + Lo + C) / 3
    piv = {"P": P, "R1": 2 * P - Lo, "S1": 2 * P - H, "R2": P + (H - Lo), "S2": P - (H - Lo)}
    cand = [
        (min(l[-10:]), "ต่ำสุด 10 วัน"), (max(h[-10:]), "สูงสุด 10 วัน"),
        (min(l[-20:]), "ต่ำสุด 20 วัน"), (max(h[-20:]), "สูงสุด 20 วัน"),
        (min(l[-252:]), "ต่ำสุด 52 สัปดาห์"), (max(h[-252:]), "สูงสุด 52 สัปดาห์"),
        (L(S["ema20"]), "EMA20"), (L(S["sma50"]), "SMA50"), (L(S["sma200"]), "SMA200"),
        (L(S["bbu"]), "Bollinger บน"), (L(S["bbl"]), "Bollinger ล่าง"),
        (piv["R1"], "Pivot R1"), (piv["R2"], "Pivot R2"), (piv["S1"], "Pivot S1"), (piv["S2"], "Pivot S2"),
    ]
    sup = sorted([x for x in cand if x[0] is not None and x[0] < price * 0.999], key=lambda x: -x[0])
    res = sorted([x for x in cand if x[0] is not None and x[0] > price * 1.001], key=lambda x: x[0])

    def merge(items):
        out = []
        for val, name in items:
            if out and abs(out[-1]["v"] - val) < 0.35 * atr:
                if name not in out[-1]["n"]:
                    out[-1]["n"] += ", " + name
                continue
            out.append({"v": val, "n": name})
        return out[:3]

    sup, res = merge(sup), merge(res)
    for x in sup + res:
        x["v"] = rnd(x["v"], dp)
    stop = price - 2 * atr
    tgt = next((x["v"] for x in res if x["v"] - price >= 0.5 * atr), price + 3 * atr)
    rr = (tgt - price) / (price - stop) if price > stop else None
    return {
        "support": sup, "resist": res,
        "pivot": {k: rnd(v, dp) for k, v in piv.items()},
        "stop": rnd(stop, dp), "target": rnd(tgt, dp), "rr": rnd(rr, 2), "atr": rnd(atr, dp),
    }


def plan_text(short, mid, lv, price, dp):
    s1 = lv["support"][0]["v"] if lv["support"] else None
    r1 = lv["resist"][0]["v"] if lv["resist"] else None
    f = lambda x: fmt(x, dp) if x is not None else "-"  # noqa: E731
    k = short["key"]
    trend = "แนวโน้มหลักยังเป็นขาขึ้น" if mid["score"] >= 20 else \
        "แนวโน้มหลักยังเป็นขาลง" if mid["score"] <= -20 else "แนวโน้มหลักยังไม่ชัดเจน"
    if k in ("buy", "accum") and lv["rr"] is not None and lv["rr"] < 1:
        t = (f"สัญญาณระยะสั้นเป็นบวก แต่ราคาใกล้แนวต้าน {f(lv['target'])} "
             f"(Risk:Reward ≈ 1:{lv['rr']:.1f}) ยังไม่คุ้มที่จะไล่ซื้อ รอจังหวะย่อแถว {f(s1)} "
             f"หรือรอให้ผ่าน {f(lv['target'])} ไปได้ก่อน จุดตัดขาดทุน {f(lv['stop'])} (2×ATR) — {trend}")
        if mid["score"] <= -20:
            t += " จึงควรเป็นการเก็งกำไรรอบสั้นและใช้เงินไม่มาก"
    elif k in ("buy", "accum"):
        zone = f"{f(s1)}–{f(price)}" if s1 else f"แถว {f(price)}"
        t = (f"สัญญาณระยะสั้นเป็นบวก พิจารณาทยอยซื้อโซน {zone} ตั้งจุดตัดขาดทุนที่ {f(lv['stop'])} "
             f"(2×ATR) เป้าหมายแรก {f(lv['target'])}")
        if lv["rr"]:
            t += f" (Risk:Reward ≈ 1:{lv['rr']:.1f})"
        t += f" — {trend}"
        if mid["score"] <= -20:
            t += " จึงควรเป็นการเก็งกำไรรอบสั้นและใช้เงินไม่มาก"
    elif k == "hold":
        t = (f"สัญญาณยังก้ำกึ่ง รอดูก่อน: ยืนเหนือ {f(r1)} ได้ถือเป็นสัญญาณบวก "
             f"หากหลุด {f(s1)} ถือเป็นสัญญาณลบ — {trend}")
    else:
        t = (f"สัญญาณระยะสั้นเป็นลบ ยังไม่ควรเข้าซื้อเพิ่ม ผู้ที่ถืออยู่พิจารณาลดน้ำหนักหากหลุด {f(s1)} "
             f"รอให้กลับมายืนเหนือ {f(r1)} ก่อนพิจารณาใหม่ — {trend}")
    return t


# ---------------------------------------------------------------- ข่าว

POS = ["พุ่ง", "ทะยาน", "บวก", "ปรับขึ้น", "ฟื้น", "แข็งแกร่ง", "กำไรเพิ่ม", "กำไรโต", "กำไรพุ่ง", "นิวไฮ",
       "สูงสุดเป็นประวัติการณ์", "ทุบสถิติ", "แรงซื้อ", "อัปเกรด", "เติบโต", "ดีกว่าคาด", "เกินคาด",
       "รีบาวด์", "ขยายตัว", "เชิงบวก", "หนุน", "คึกคัก", "ปันผลสูง", "เด้ง",
       "surge", "soar", "jump", "rall", "gain", "beat", "record high", "upgrade", "bullish",
       "outperform", "rebound", "climb", "boost", "strong"]
NEG = ["ร่วง", "ดิ่ง", "ทรุด", "ติดลบ", "ลดลง", "ขาดทุน", "กำไรลด", "แรงขาย", "เทขาย", "กดดัน",
       "ต่ำสุด", "วิกฤต", "ชะลอ", "หดตัว", "กังวล", "ฟ้อง", "สอบสวน", "ดาวน์เกรด", "ต่ำกว่าคาด",
       "เสี่ยง", "ผันผวน", "ถล่ม", "ซบเซา", "ร่วงแรง", "หลุด",
       "plunge", "slump", "fall", "drop", "sink", "tumble", "miss", "downgrade", "bearish",
       "loss", "lawsuit", "probe", "warn", "weak", "fear", "selloff", "sell-off", "crash", "slide"]


def tone(title):
    t = title.lower()
    p = sum(1 for w in POS if w in t)
    n = sum(1 for w in NEG if w in t)
    return (p > n) - (p < n)


def asset_keywords(a):
    """คำที่ต้องปรากฏในหัวข่าว จึงถือว่าข่าวนั้นเกี่ยวกับสินทรัพย์นี้"""
    kws = [a["name"]] + list(a.get("kw", []))
    if not a.get("kw"):
        for q in a.get("news", {}).values():
            for part in q.split(" OR "):
                part = part.replace("หุ้น", " ")
                part = re.sub(r"(?i)\b(stock|price|composite)\b", " ", part)
                part = " ".join(part.split())
                if len(part) >= 2:
                    kws.append(part)
    return list(dict.fromkeys(kws))


def mentions(title, kws):
    for k in kws:
        if re.fullmatch(r"[\x00-\x7f]+", k):     # คำภาษาอังกฤษ: ต้องเป็นคำเต็ม (PTT ไม่นับ PTTEP)
            if re.search(r"(?<![A-Za-z0-9])" + re.escape(k) + r"(?![A-Za-z0-9])", title, re.I):
                return True
        elif k in title:
            return True
    return False


def gnews(url, limit=40):
    raw = http_get(url)
    root = ET.fromstring(raw)
    out = []
    for it in root.iter("item"):
        title = " ".join(html.unescape(it.findtext("title") or "").split())
        link = (it.findtext("link") or "").strip()
        src_el = it.find("source")
        src = (src_el.text or "").strip() if src_el is not None else ""
        if src and title.endswith(" - " + src):
            title = title[: -(len(src) + 3)].strip()
        pub = it.findtext("pubDate")
        try:
            t = parsedate_to_datetime(pub).astimezone(dt.timezone.utc) if pub else None
        except Exception:  # noqa: BLE001
            t = None
        cl = (it.findtext("description") or "").count("<li>")
        if not title or not link.startswith("https://"):
            continue
        out.append({"title": title, "link": link, "source": src,
                    "time": t.isoformat().replace("+00:00", "Z") if t else None, "cluster": cl})
        if len(out) >= limit:
            break
    return out


def gnews_url(query=None, topic=None, lang="th"):
    loc = "hl=th&gl=TH&ceid=TH:th" if lang == "th" else "hl=en-US&gl=US&ceid=US:en"
    if topic == "TOP":
        return f"https://news.google.com/rss?{loc}"
    if topic:
        return f"https://news.google.com/rss/headlines/section/topic/{topic}?{loc}"
    return f"https://news.google.com/rss/search?q={urllib.parse.quote(query)}&{loc}"


def norm_key(title):
    return re.sub(r"[\W_]+", "", title.lower())[:42]


def within(item, now, hours):
    if not item.get("time"):
        return True
    t = dt.datetime.fromisoformat(item["time"].replace("Z", "+00:00"))
    return (now - t).total_seconds() <= hours * 3600


# ---------------------------------------------------------------- main

def build(out_dir, prev_base=None):
    now = dt.datetime.now(dt.timezone.utc)
    cfg = json.load(open(os.path.join(ROOT, "config", "watchlist.json"), encoding="utf-8"))
    os.makedirs(os.path.join(out_dir, "history"), exist_ok=True)
    errors = []

    prev = None
    if prev_base:
        try:
            prev = json.loads(http_get(prev_base.rstrip("/") + "/latest.json", tries=1))
        except Exception as e:  # noqa: BLE001
            log("ไม่มีข้อมูลรอบก่อน:", e)

    usdthb = None
    try:
        _, fx = fetch_chart(cfg["aux"]["usdthb"])
        usdthb = fx[-1][4]
    except Exception as e:  # noqa: BLE001
        errors.append(f"USDTHB: {e}")

    assets = []
    for a in cfg["assets"]:
        log("ราคา", a["symbol"])
        try:
            meta, rows = fetch_chart(a["symbol"], a.get("hourly", False))
            if len(rows) < 60:
                raise ValueError(f"ข้อมูลน้อยเกินไป ({len(rows)} แท่ง)")
        except Exception as e:  # noqa: BLE001
            errors.append(f"{a['symbol']}: {e}")
            old = next((x for x in (prev or {}).get("assets", []) if x["id"] == a["id"]), None)
            if old:
                old["stale"] = True
                assets.append(old)
                try:
                    hist = http_get(prev_base.rstrip("/") + f"/history/{a['id']}.json", tries=1)
                    open(os.path.join(out_dir, "history", f"{a['id']}.json"), "wb").write(hist)
                except Exception:  # noqa: BLE001
                    pass
            continue
        A = analyze(rows)
        c, S = A["c"], A["S"]
        price = c[-1]
        dp = dp_for(price)
        L = ta.last
        short, mid = short_signal(A), mid_signal(A)
        lv = levels(A, dp)
        item = {
            "id": a["id"], "symbol": a["symbol"], "name": a["name"], "name_th": a["name_th"],
            "group": a["group"], "kind": a["kind"], "currency": meta.get("currency", ""),
            "date": A["d"][-1], "price": rnd(price, dp), "dp": dp,
            "chg": rnd(price - c[-2], dp), "chg_pct": rnd(pct(price, c[-2]), 2),
            "ret": {k: rnd(v, 2) for k, v in returns(c).items()},
            "ind": {
                "rsi": rnd(L(S["rsi"]), 1), "macd": rnd(L(S["macd"]), dp + 1), "sig": rnd(L(S["sig"]), dp + 1),
                "hist": rnd(L(S["hist"]), dp + 1), "k": rnd(L(S["k"]), 1), "d": rnd(L(S["d"]), 1),
                "ema20": rnd(L(S["ema20"]), dp), "sma50": rnd(L(S["sma50"]), dp),
                "sma200": rnd(L(S["sma200"]), dp), "bbu": rnd(L(S["bbu"]), dp), "bbl": rnd(L(S["bbl"]), dp),
                "atr": rnd(L(S["atr"]), dp), "atr_pct": rnd((L(S["atr"]) or 0) / price * 100, 2),
                "adx": rnd(L(S["adx"]), 1), "pdi": rnd(L(S["pdi"]), 1), "mdi": rnd(L(S["mdi"]), 1),
                "vol_ratio": rnd(A["v"][-1] / L(S["vavg"]), 2) if L(S["vavg"]) else None,
                "hi52": rnd(max(A["h"][-252:]), dp), "lo52": rnd(min(A["l"][-252:]), dp),
            },
            "short": short, "mid": mid, "levels": lv,
            "plan": plan_text(short, mid, lv, price, dp),
            "events": events(A),
            "spark": [rnd(x, dp) for x in c[-30:]],
        }
        if a["id"] == "gold" and usdthb:
            item["thb"] = {"usdthb": rnd(usdthb, 3),
                           "baht_weight": round(price * usdthb * GOLD_BAHT_FACTOR / 50) * 50}
        if a["id"] == "gold":
            try:
                item["gta"] = fetch_gta()
            except Exception as e:  # noqa: BLE001
                errors.append(f"ราคาสมาคมค้าทองคำ: {e}")
                old = next((x for x in (prev or {}).get("assets", []) if x["id"] == "gold"), None)
                if old and old.get("gta"):
                    item["gta"] = dict(old["gta"], stale=True)
        # ไฟล์ประวัติสำหรับกราฟ
        n0 = max(0, len(c) - HISTORY_BARS)
        sl = lambda arr, p=dp: [rnd(x, p) for x in arr[n0:]]  # noqa: E731
        hist = {"d": A["d"][n0:], "o": sl(A["o"]), "h": sl(A["h"]), "l": sl(A["l"]), "c": sl(c),
                "v": A["v"][n0:], "sma20": sl(S["sma20"]), "sma50": sl(S["sma50"]),
                "sma200": sl(S["sma200"]), "bbu": sl(S["bbu"]), "bbl": sl(S["bbl"]),
                "rsi": sl(S["rsi"], 1), "macd": sl(S["macd"], dp + 1), "sig": sl(S["sig"], dp + 1),
                "hist": sl(S["hist"], dp + 1)}
        with open(os.path.join(out_dir, "history", f"{a['id']}.json"), "w", encoding="utf-8") as fh:
            json.dump(hist, fh, ensure_ascii=False, separators=(",", ":"))
        assets.append(item)
        time.sleep(0.25)

    # ---- ข่าวรายสินทรัพย์ + โทนข่าว
    by_id = {x["id"]: x for x in assets}
    for a in cfg["assets"]:
        item = by_id.get(a["id"])
        if not item or item.get("stale"):
            continue
        news, seen = [], set()
        kws = asset_keywords(a)
        for lang in ("th", "en"):
            q = a.get("news", {}).get(lang)
            if not q:
                continue
            try:
                for n in gnews(gnews_url(q + " when:3d", lang=lang), limit=15):
                    k = norm_key(n["title"])
                    if k in seen or not mentions(n["title"], kws):
                        continue
                    seen.add(k)
                    n["tone"] = tone(n["title"])
                    n.pop("cluster", None)
                    news.append(n)
            except Exception as e:  # noqa: BLE001
                errors.append(f"news {a['id']} {lang}: {e}")
            time.sleep(0.3)
        news.sort(key=lambda n: n.get("time") or "", reverse=True)
        news = news[:8]
        pos = sum(1 for n in news if n["tone"] > 0)
        neg = sum(1 for n in news if n["tone"] < 0)
        tscore = (pos - neg) / (pos + neg + 2)          # -1..1 (หด เข้าหา 0 เมื่อข่าวน้อย)
        item["news"] = news
        item["news_tone"] = {"score": round(tscore, 2), "pos": pos, "neg": neg, "n": len(news)}
        overall = clamp(round(0.45 * item["short"]["score"] + 0.45 * item["mid"]["score"] + 10 * tscore))
        lab, key = label_for(overall)
        item["overall"] = {"score": overall, "label": lab, "key": key}

    # ---- ข่าวทั่วไปตามหมวด
    cats = {"economy": "BUSINESS", "thai": "NATION", "world": "WORLD", "tech": "TECHNOLOGY"}
    news_out, pool = {}, []
    top_keys = set()
    try:
        for n in gnews(gnews_url(topic="TOP")):
            top_keys.add(norm_key(n["title"]))
    except Exception as e:  # noqa: BLE001
        errors.append(f"news top: {e}")
    for cat, topic in cats.items():
        items, seen = [], set()
        try:
            for n in gnews(gnews_url(topic=topic), limit=60):
                k = norm_key(n["title"])
                if k in seen or not within(n, now, 48):
                    continue
                seen.add(k)
                n["cat"] = cat
                items.append(n)
        except Exception as e:  # noqa: BLE001
            errors.append(f"news {cat}: {e}")
            items = (prev or {}).get("news", {}).get(cat, [])
        items.sort(key=lambda n: n.get("time") or "", reverse=True)
        news_out[cat] = items[:25]
        pool.extend(items)
        time.sleep(0.3)

    # ข่าวสำคัญ: เลือกจาก 4 หมวดที่ติดตาม ให้คะแนนตามจำนวนสำนักที่รายงาน + อยู่ในข่าวเด่นของ Google + ความใหม่
    ranked, seen = [], set()
    for n in pool:
        k = norm_key(n["title"])
        if k in seen or not within(n, now, 30):
            continue
        seen.add(k)
        age_h = 0
        if n.get("time"):
            age_h = (now - dt.datetime.fromisoformat(n["time"].replace("Z", "+00:00"))).total_seconds() / 3600
        score = n.get("cluster", 0) * 2 + (3 if k in top_keys else 0) + (3 if age_h < 12 else 1 if age_h < 24 else 0)
        ranked.append(dict(n, imp=score))
    ranked.sort(key=lambda n: (n["imp"], n.get("time") or ""), reverse=True)
    top, per_cat = [], {}
    for n in ranked:                                  # กระจายหมวด: ไม่เกิน 3 ข่าวต่อหมวด
        if per_cat.get(n["cat"], 0) >= 3:
            continue
        per_cat[n["cat"]] = per_cat.get(n["cat"], 0) + 1
        top.append(n)
        if len(top) >= 10:
            break
    news_out["top"] = top
    for lst in news_out.values():
        for n in lst:
            n.pop("cluster", None)

    # ---- สรุปภาพรวม
    live = [x for x in assets if "overall" in x or x.get("stale")]
    tradable = [x for x in live if x["kind"] != "index" and "overall" in x]

    def pick(key, rev=True, n=3, cond=lambda x: True):
        arr = [x for x in tradable if cond(x)]
        arr.sort(key=lambda x: x[key]["score"] if key != "overall" else x["overall"]["score"], reverse=rev)
        return [x["id"] for x in arr[:n]]

    highlights = {
        "top_short": pick("short", cond=lambda x: x["short"]["score"] >= 20),
        "top_mid": pick("mid", cond=lambda x: x["mid"]["score"] >= 20),
        "caution": pick("overall", rev=False, cond=lambda x: x["overall"]["score"] <= -20),
        "events": sorted(
            [dict(e, id=x["id"]) for x in live for e in x.get("events", [])],
            key=lambda e: -e["w"])[:12],
    }

    def group_summary(g, title):
        xs = [x for x in live if x["group"] == g]
        st = [x for x in xs if x["kind"] != "index" and "ind" in x]
        above50 = sum(1 for x in st if x["ind"].get("sma50") and x["price"] > x["ind"]["sma50"])
        avg = round(sum(x["overall"]["score"] for x in xs if "overall" in x) / max(1, len([x for x in xs if "overall" in x])))
        lab, key = label_for(avg)
        return {"group": g, "title": title, "ids": [x["id"] for x in xs],
                "breadth": {"above50": above50, "n": len(st)} if st else None,
                "score": avg, "label": lab, "key": key}

    markets = [group_summary("th", "หุ้นไทย"), group_summary("us", "หุ้นสหรัฐ"),
               group_summary("gold", "ทองคำ"), group_summary("crypto", "คริปโต")]
    mood_vals = [x["overall"]["score"] for x in tradable]
    mood = round(sum(mood_vals) / max(1, len(mood_vals)))
    lab, key = label_for(mood)
    counts = {k: sum(1 for x in tradable if x["overall"]["key"] == k)
              for k in ("buy", "accum", "hold", "reduce", "sell")}

    now_bkk = now.astimezone(BKK)
    out = {
        "generated_at": now.isoformat().replace("+00:00", "Z"),
        "session": "morning" if now_bkk.hour < 12 else "evening",
        "mood": {"score": mood, "label": lab, "key": key, "counts": counts},
        "markets": markets, "highlights": highlights, "assets": assets, "news": news_out,
        "errors": errors,
        "sources": ["Yahoo Finance (ราคาย้อนหลังรายวัน, อาจล่าช้า 15–20 นาที)",
                    "ราคาทองตามประกาศสมาคมค้าทองคำ ผ่าน thai-gold-api (api.chnwt.dev)",
                    "Google News RSS (ข่าวจากสำนักข่าวไทยและต่างประเทศ)"],
    }
    with open(os.path.join(out_dir, "latest.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    log(f"เสร็จ: สินทรัพย์ {len(assets)} รายการ, ข่าวสำคัญ {len(news_out['top'])}, ข้อผิดพลาด {len(errors)}")
    for e in errors:
        log("  !", e)
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "site", "data"))
    ap.add_argument("--prev", default=None)
    args = ap.parse_args()
    res = build(args.out, args.prev)
    ok = sum(1 for x in res["assets"] if not x.get("stale"))
    sys.exit(0 if ok > 0 else 1)
