#!/usr/bin/env python3
"""
把「浅色背景（白色 / 透明棋盘格）」的立绘扣成真正的 RGBA 透明图。

为什么不用简单的「白色→透明」阈值：女仆裙的围裙、长袜、头饰全是白的，
直接按颜色抠会把衣服也捅成洞。所以走**从画面边缘往里泛洪**：
只有和边界连通、且符合「浅色背景」特征的像素才会被去掉，
被深蓝描边围起来的白色区块（围裙、袜子）天然保留。

用法：
  python scripts/matte-lightbg.py 输入.png [输出.png]
不给输出路径就写成 输入_matte.png，并同时输出一张 *_check.png（铺在浅灰底上看洞）。
"""
import sys
import os
from collections import deque

from PIL import Image


def is_bg(px):
    r, g, b = px[0], px[1], px[2]
    return min(r, g, b) > 198 and (max(r, g, b) - min(r, g, b)) <= 16


def matte(src, dst):
    im = Image.open(src).convert('RGB')
    w, h = im.size
    px = im.load()

    # 1) 从四边泛洪，标记「与边界连通的浅色背景」
    mask = bytearray(w * h)
    q = deque()

    def push(x, y):
        i = y * w + x
        if mask[i]:
            return
        if not is_bg(px[x, y]):
            return
        mask[i] = 1
        q.append((x, y))

    for x in range(w):
        push(x, 0)
        push(x, h - 1)
    for y in range(h):
        push(0, y)
        push(w - 1, y)

    while q:
        x, y = q.popleft()
        if x > 0:
            push(x - 1, y)
        if x < w - 1:
            push(x + 1, y)
        if y > 0:
            push(x, y - 1)
        if y < h - 1:
            push(x, y + 1)

    # 2) 生成 alpha：背景 0；紧贴背景的一圈给半透明，压掉白边
    alpha = Image.new('L', (w, h), 255)
    ap = alpha.load()
    for y in range(h):
        for x in range(w):
            if mask[y * w + x]:
                ap[x, y] = 0

    edge = []
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            if mask[y * w + x]:
                continue
            if (mask[y * w + x - 1] or mask[y * w + x + 1] or
                    mask[(y - 1) * w + x] or mask[(y + 1) * w + x]):
                if is_bg(px[x, y]):
                    edge.append((x, y))
    for (x, y) in edge:
        ap[x, y] = 90

    out = im.convert('RGBA')
    out.putalpha(alpha)

    # 3) 按内容裁边，但保留底部留一点呼吸位（贴地阴影要靠底边）
    bbox = out.getbbox()
    if bbox:
        l, t, r, b = bbox
        out = out.crop((max(0, l - 6), max(0, t - 6), min(w, r + 6), min(h, b + 6)))

    out.save(dst)

    # 4) 检查图：铺在浅灰上，一眼看出有没有把围裙捅出洞
    chk = Image.new('RGBA', out.size, (246, 247, 251, 255))
    chk.alpha_composite(out)
    chk.convert('RGB').save(os.path.splitext(dst)[0] + '_check.png')
    print(dst, out.size, 'checks:', os.path.splitext(dst)[0] + '_check.png')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    s = sys.argv[1]
    d = sys.argv[2] if len(sys.argv) > 2 else os.path.splitext(s)[0] + '_matte.png'
    matte(s, d)
