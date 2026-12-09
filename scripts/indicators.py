"""ตัวชี้วัดทางเทคนิค (คำนวณด้วย Python ล้วน ไม่ต้องติดตั้งไลบรารีเพิ่ม)

ทุกฟังก์ชันรับ list ของตัวเลข และคืน list ความยาวเท่าเดิม
ช่วงต้นที่ข้อมูลยังไม่พอจะเป็น None
"""
import math


def sma(x, n):
    out = [None] * len(x)
    for i in range(n - 1, len(x)):
        w = x[i - n + 1:i + 1]
        if any(v is None for v in w):
            continue
        out[i] = sum(w) / n
    return out


def _smooth(x, n, k):
    """EMA/Wilder smoothing เริ่มจาก SMA ของ n ค่าแรกที่ไม่ใช่ None"""
    out = [None] * len(x)
    start = next((i for i, v in enumerate(x) if v is not None), None)
    if start is None or len(x) - start < n:
        return out
    seed = x[start:start + n]
    if any(v is None for v in seed):
        return out
    e = sum(seed) / n
    out[start + n - 1] = e
    for i in range(start + n, len(x)):
        v = x[i]
        if v is not None:
            e = v * k + e * (1 - k)
        out[i] = e
    return out


def ema(x, n):
    return _smooth(x, n, 2 / (n + 1))


def rma(x, n):
    """Wilder's moving average (ใช้ใน RSI, ATR, ADX)"""
    return _smooth(x, n, 1 / n)


def rsi(c, n=14):
    gains = [None] + [max(c[i] - c[i - 1], 0.0) for i in range(1, len(c))]
    losses = [None] + [max(c[i - 1] - c[i], 0.0) for i in range(1, len(c))]
    ag, al = rma(gains, n), rma(losses, n)
    out = [None] * len(c)
    for i in range(len(c)):
        if ag[i] is None or al[i] is None:
            continue
        out[i] = 100.0 if al[i] == 0 else 100 - 100 / (1 + ag[i] / al[i])
    return out


def macd(c, fast=12, slow=26, signal=9):
    ef, es = ema(c, fast), ema(c, slow)
    line = [None if a is None or b is None else a - b for a, b in zip(ef, es)]
    sig = ema(line, signal)
    hist = [None if a is None or b is None else a - b for a, b in zip(line, sig)]
    return line, sig, hist


def bollinger(c, n=20, k=2.0):
    mid = sma(c, n)
    up, lo = [None] * len(c), [None] * len(c)
    for i in range(n - 1, len(c)):
        m = mid[i]
        sd = math.sqrt(sum((v - m) ** 2 for v in c[i - n + 1:i + 1]) / n)
        up[i], lo[i] = m + k * sd, m - k * sd
    return mid, up, lo


def stochastic(h, l, c, n=14, smooth_k=3, d=3):
    raw = [None] * len(c)
    for i in range(n - 1, len(c)):
        hh, ll = max(h[i - n + 1:i + 1]), min(l[i - n + 1:i + 1])
        raw[i] = 50.0 if hh == ll else (c[i] - ll) / (hh - ll) * 100
    k = sma(raw, smooth_k)
    return k, sma(k, d)


def atr_adx(h, l, c, n=14):
    tr, pdm, mdm = [None], [None], [None]
    for i in range(1, len(c)):
        tr.append(max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])))
        up, dn = h[i] - h[i - 1], l[i - 1] - l[i]
        pdm.append(up if up > dn and up > 0 else 0.0)
        mdm.append(dn if dn > up and dn > 0 else 0.0)
    atr, sp, sm = rma(tr, n), rma(pdm, n), rma(mdm, n)
    pdi, mdi, dx = [None] * len(c), [None] * len(c), [None] * len(c)
    for i in range(len(c)):
        if atr[i] and sp[i] is not None and sm[i] is not None:
            pdi[i] = 100 * sp[i] / atr[i]
            mdi[i] = 100 * sm[i] / atr[i]
            s = pdi[i] + mdi[i]
            dx[i] = 0.0 if s == 0 else 100 * abs(pdi[i] - mdi[i]) / s
    return atr, rma(dx, n), pdi, mdi


def last(x, back=0):
    """ค่าล่าสุด (หรือย้อนหลัง back แท่ง) ที่ไม่ใช่ None"""
    i = len(x) - 1 - back
    return x[i] if 0 <= i < len(x) else None


def cross_within(a, b, bars):
    """หาว่า a ตัด b ภายใน bars แท่งล่าสุดหรือไม่
    คืน (+1 ตัดขึ้น / -1 ตัดลง / 0 ไม่ตัด, จำนวนแท่งที่ผ่านมา)"""
    n = len(a)
    for back in range(0, bars):
        i = n - 1 - back
        if i < 1:
            break
        if None in (a[i], b[i], a[i - 1], b[i - 1]):
            continue
        if a[i - 1] <= b[i - 1] and a[i] > b[i]:
            return 1, back
        if a[i - 1] >= b[i - 1] and a[i] < b[i]:
            return -1, back
    return 0, None
