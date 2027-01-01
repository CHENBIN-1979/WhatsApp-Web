#!/usr/bin/env python3
"""SVG path → PIL mask（支持 M/L/H/V/C/S/Q/T/A/Z，大小写；多子路径按 even-odd 组合）。
用途：把 simple-icons 的 WhatsApp 轮廓（viewBox 0 0 24 24）光栅成图标掩膜。
"""
import math, re
from PIL import Image, ImageDraw


def _num(tok):
    return float(tok)


def tokenize(d):
    # 数字（含 e 记数、连写负号/小数点）与指令字母
    return re.findall(r'[MmLlHhVvCcSsQqTtAaZz]|-?\d*\.?\d+(?:[eE][-+]?\d+)?', d)


def _cubic(p0, p1, p2, p3, n=24):
    out = []
    for i in range(1, n + 1):
        t = i / n
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t**3 * p3[1]
        out.append((x, y))
    return out


def _quad(p0, p1, p2, n=20):
    out = []
    for i in range(1, n + 1):
        t = i / n
        mt = 1 - t
        out.append((mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
                    mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]))
    return out


def _arc(p0, rx, ry, phi_deg, fa, fs, p1, n=48):
    """endpoint → center 参数化后采样（SVG spec F.6）。"""
    if p0 == p1:
        return []
    if rx == 0 or ry == 0:
        return [p1]
    phi = math.radians(phi_deg)
    c, s = math.cos(phi), math.sin(phi)
    x1p = c * (p0[0] - p1[0]) / 2 + s * (p0[1] - p1[1]) / 2
    y1p = -s * (p0[0] - p1[0]) / 2 + c * (p0[1] - p1[1]) / 2
    rx, ry = abs(rx), abs(ry)
    lam = (x1p / rx) ** 2 + (y1p / ry) ** 2
    if lam > 1:
        rx *= math.sqrt(lam); ry *= math.sqrt(lam)
    sign = -1 if fa == fs else 1
    num = max(rx**2 * ry**2 - rx**2 * y1p**2 - ry**2 * x1p**2, 0)
    den = rx**2 * y1p**2 + ry**2 * x1p**2
    co = sign * math.sqrt(num / den) if den else 0
    cxp = co * rx * y1p / ry
    cyp = co * -ry * x1p / rx
    cx = c * cxp - s * cyp + (p0[0] + p1[0]) / 2
    cy = s * cxp + c * cyp + (p0[1] + p1[1]) / 2

    def angle(ux, uy, vx, vy):
        dot = ux * vx + uy * vy
        ln = math.hypot(ux, uy) * math.hypot(vx, vy) or 1
        a = math.acos(max(-1, min(1, dot / ln)))
        if ux * vy - uy * vx < 0:
            a = -a
        return a

    th1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    dth = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if fs == 0 and dth > 0:
        dth -= 2 * math.pi
    if fs == 1 and dth < 0:
        dth += 2 * math.pi
    out = []
    for i in range(1, n + 1):
        t = th1 + dth * i / n
        px = c * rx * math.cos(t) - s * ry * math.sin(t) + cx
        py = s * rx * math.cos(t) + c * ry * math.sin(t) + cy
        out.append((px, py))
    return out


def path_subpaths(d, scale=1.0, ox=0.0, oy=0.0):
    """返回子路径折线列表（已缩放/平移）。"""
    t = tokenize(d)
    subs, pts = [], []
    i = 0
    cur = start = (0.0, 0.0)
    cmd = None
    prev_c = prev_q = None

    def flush():
        nonlocal pts
        if len(pts) > 2:
            subs.append(list(pts))
        pts = []

    while i < len(t):
        tok = t[i]
        if re.match(r'[A-Za-z]', tok):
            if cmd and cmd.upper() == 'Z' and pts:
                flush()
            cmd = tok
            i += 1
            if cmd in 'Mm':
                x, y = float(t[i]), float(t[i + 1]); i += 2
                cur = (x, y) if cmd == 'M' else (cur[0] + x, cur[1] + y)
                flush()
                pts.append(cur)
                start = cur
            continue
        if cmd is None:
            i += 1
            continue
        rel = cmd.islower()
        C = cmd.upper()
        if C == 'M':
            x, y = float(t[i]), float(t[i + 1]); i += 2
            cur = (x, y) if not rel else (cur[0] + x, cur[1] + y)
            flush()
            pts.append(cur); start = cur
            cmd = 'L' if not rel else 'l'
        elif C == 'L':
            x, y = float(t[i]), float(t[i + 1]); i += 2
            cur = (x, y) if not rel else (cur[0] + x, cur[1] + y)
            pts.append(cur)
        elif C == 'H':
            x = float(t[i]); i += 1
            cur = (x if not rel else cur[0] + x, cur[1]); pts.append(cur)
        elif C == 'V':
            y = float(t[i]); i += 1
            cur = (cur[0], y if not rel else cur[1] + y); pts.append(cur)
        elif C == 'C':
            v = [float(t[i + k]) for k in range(6)]; i += 6
            p1 = (v[0], v[1]); p2 = (v[2], v[3]); p3 = (v[4], v[5])
            if rel:
                p1 = (cur[0] + p1[0], cur[1] + p1[1]); p2 = (cur[0] + p2[0], cur[1] + p2[1]); p3 = (cur[0] + p3[0], cur[1] + p3[1])
            pts += _cubic(cur, p1, p2, p3); prev_c = p2; cur = p3
        elif C == 'S':
            v = [float(t[i + k]) for k in range(4)]; i += 4
            p2 = (v[0], v[1]); p3 = (v[2], v[3])
            if rel:
                p2 = (cur[0] + p2[0], cur[1] + p2[1]); p3 = (cur[0] + p3[0], cur[1] + p3[1])
            p1 = (2 * cur[0] - prev_c[0], 2 * cur[1] - prev_c[1]) if prev_c else cur
            pts += _cubic(cur, p1, p2, p3); prev_c = p2; cur = p3
        elif C == 'Q':
            v = [float(t[i + k]) for k in range(4)]; i += 4
            p1 = (v[0], v[1]); p2 = (v[2], v[3])
            if rel:
                p1 = (cur[0] + p1[0], cur[1] + p1[1]); p2 = (cur[0] + p2[0], cur[1] + p2[1])
            pts += _quad(cur, p1, p2); prev_q = p1; cur = p2
        elif C == 'T':
            v = [float(t[i + k]) for k in range(2)]; i += 2
            p2 = (v[0], v[1])
            if rel:
                p2 = (cur[0] + p2[0], cur[1] + p2[1])
            p1 = (2 * cur[0] - prev_q[0], 2 * cur[1] - prev_q[1]) if prev_q else cur
            pts += _quad(cur, p1, p2); prev_q = p1; cur = p2
        elif C == 'A':
            v = [float(t[i]), float(t[i + 1]), float(t[i + 2])]
            i += 3
            for _ in range(2):  # large-arc / sweep：单字符，可能与后续数字连写
                while len(t[i]) > 1 and t[i][0] in '01':
                    tok = t[i]
                    t[i] = tok[1:]
                    v.append(float(tok[0]))
                    break
                else:
                    v.append(float(t[i])); i += 1
            v += [float(t[i]), float(t[i + 1])]; i += 2
            p1 = (v[5], v[6])
            if rel:
                p1 = (cur[0] + p1[0], cur[1] + p1[1])
            pts += _arc(cur, v[0], v[1], v[2], int(float(v[3])), int(float(v[4])), p1)
            cur = p1
        elif C == 'Z':
            pts.append(start); flush(); cur = start
        else:
            i += 1
    flush()
    if ox or oy or scale != 1.0:
        subs = [[(x * scale + ox, y * scale + oy) for x, y in sp] for sp in subs]
    return subs


def mask_from_path(d, size, vb=24.0, pad=0.0):
    """even-odd 组合所有子路径 → L 掩膜（size×size）。pad 为四周留白比例。"""
    from PIL import ImageChops
    k = (size * (1 - 2 * pad)) / vb
    subs = path_subpaths(d, scale=k, ox=size * pad, oy=size * pad)
    m = Image.new("L", (size, size), 0)
    for sp in subs:
        layer = Image.new("L", (size, size), 0)
        ImageDraw.Draw(layer).polygon(sp, fill=255)
        layer = layer.point(lambda v: 255 if v > 127 else 0)
        m = ImageChops.difference(m, layer)  # 二值掩膜 difference == XOR（even-odd）
    return m


def _xor(a, b):
    from PIL import ImageChops
    return ImageChops.difference(a, b)
