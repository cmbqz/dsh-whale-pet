# -*- coding: utf-8 -*-
"""
把 AI 出的姿势图合成成一套可直接用的皮套帧。

为什么要这一步：
  出图工具给的画布大小、角色占比、留白都不一样。直接塞进皮套，
  渲染器按「全皮套最大帧」统一缩放，结果就是切姿势时角色忽大忽小、脚不着地。
  所以这里统一做三件事：
    1. 抠白底（和页面里同一套 flood fill，免得分层不一致）
    2. 按「同一比例尺」缩放：只在对超宽帧时轻微缩小，尽量保留原比例
    3. 贴进同一张 1024x1536 画布，内容底边对齐 GROUND_Y
  这样所有帧尺寸完全一致，渲染器的 k 只有一个值，永远不会跳。

用法：python scripts/compose-skin.py
"""
import os
from collections import deque

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'art-raw')
OUT = os.path.join(ROOT, 'skins', 'whale-maid')

CANVAS = (1024, 1536)
GROUND_Y = 1528          # 内容底边贴这里，下面留 8px 防锯齿被切
SAFE_W = 1000            # 内容最大宽度，两侧各留 12px
# 站姿的高度就是全皮套的高度上限。侧身帧往往画得比正面高一截，
# 如果放任它超出去，渲染器会按「最大帧」重新统一缩放，canvas 跟着变大、
# 所有姿势都会缩水，切姿势时也会看出身高在跳。
SAFE_H = 1378

# 帧名 -> (源文件, 缩放策略)
#   缩放策略 'fit' = 按 SAFE_W 自动收缩；数字 = 固定缩放比
FRAMES = [
    ('stand.png',  'assets/whale-full.png',                              1.0),
    ('prone.png',  'art-raw/Repose_this_exact_same_charact_2026-11-28T05-28-29.png', 'fit'),
    ('crawl_0.png', 'art-raw/Repose_this_exact_same_charact_2026-11-28T05-29-09.png', 'fit'),
    ('crawl_1.png', 'art-raw/Same_character__same_art_style_2026-11-28T05-31-43.png', 'fit'),
    ('supine.png', 'art-raw/Same_character__same_art_style_2026-11-28T05-33-03.png', 'fit'),
    ('sleep.png',  'art-raw/Same_character__same_art_style_2026-11-28T05-33-22.png', 'fit'),
    # 侧身帧：走动用两拍（左右腿交替），爬行也用两拍（停住时原地爬，不能是静止图）
    ('walk_0.png',      'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T06-24-22.png', 'fit'),
    ('walk_1.png',      'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T06-25-20.png', 'fit'),
    ('crawl_side.png',  'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T06-25-37.png', 'fit'),
    ('crawl_side_1.png', 'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T06-32-11.png', 'fit'),
    # 朝左走：镜像翻转会把明暗也翻过去（光从哪边来会跟着反），所以真的画了一套
    ('walk_l0.png', 'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T07-05-20.png', 'fit'),
    ('walk_l1.png', 'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T07-06-20.png', 'fit'),
    # 被拎在半空：脚离地、四肢下垂，比拿站姿硬拉长可信得多
    ('lift.png',    'art-raw/IMPORTANT__this_is_NOT_a_front_2026-11-28T07-05-42.png', 'fit'),
    # 背身：真的画了背面（后脑、围裙蝴蝶结、后裙摆），不是拿站姿翻个面糊弄
    ('back.png',    'art-raw/Same_exact_chibi_character__sa_2026-11-29T10-58-47.png', 1.046),
]

# 同一段动画的各帧必须用同一个缩放比，否则播起来会「呼吸」——忽大忽小
SAME_SCALE_GROUPS = [('crawl_0.png', 'crawl_1.png'), ('walk_0.png', 'walk_1.png'),
                     ('crawl_side.png', 'crawl_side_1.png'), ('walk_l0.png', 'walk_l1.png')]


def cut_white(im):
    """从四边 flood fill 掉接近纯白的像素，只删连通的背景，不碰角色身上的白"""
    im = im.convert('RGBA')
    w, h = im.size
    px = im.load()
    seen = bytearray(w * h)
    q = deque()
    for x in range(w):
        q.append((x, 0))
        q.append((x, h - 1))
    for y in range(h):
        q.append((0, y))
        q.append((w - 1, y))
    while q:
        x, y = q.popleft()
        if x < 0 or y < 0 or x >= w or y >= h:
            continue
        p = y * w + x
        if seen[p]:
            continue
        r, g, b, a = px[x, y]
        if not (a > 8 and r > 232 and g > 232 and b > 232):
            continue
        seen[p] = 1
        px[x, y] = (0, 0, 0, 0)
        q.append((x + 1, y))
        q.append((x - 1, y))
        q.append((x, y + 1))
        q.append((x, y - 1))
    return im


def fit_scale(im):
    """按宽、高两条安全线取最保守的缩放比。只缩不放，避免小图被拉糊。"""
    return min(1.0, SAFE_W / im.width, SAFE_H / im.height)


def main():
    os.makedirs(OUT, exist_ok=True)
    loaded = {}
    for name, src, mode in FRAMES:
        path = os.path.join(ROOT, src)
        im = cut_white(Image.open(path))
        bb = im.getbbox()
        loaded[name] = [im.crop(bb), mode, bb]

    # 同组动画取同一个缩放比（取组内最小的那个，谁都不会被切）
    for group in SAME_SCALE_GROUPS:
        kmins = []
        for n in group:
            im = loaded[n][0]
            kmins.append(fit_scale(im))
        k = min(kmins)
        for n in group:
            loaded[n][1] = k

    for name, (im, mode, bb) in loaded.items():
        k = fit_scale(im) if mode == 'fit' else mode
        if k != 1.0:
            im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
        canvas = Image.new('RGBA', CANVAS, (0, 0, 0, 0))
        x = (CANVAS[0] - im.width) // 2
        y = GROUND_Y - im.height
        canvas.alpha_composite(im, (max(0, x), max(0, y)))
        canvas.save(os.path.join(OUT, name))
        print('%-12s 源 %sx%s  缩放 %.3f  -> %dx%d  贴 (%d,%d)' % (
            name, bb[2] - bb[0], bb[3] - bb[1], k, im.width, im.height, x, y))

    # 验收用对照图：全部帧横排，脚底线画一条
    names = [f[0] for f in FRAMES]
    thumb_w = 240
    k = thumb_w / CANVAS[0]
    sheet = Image.new('RGBA', (thumb_w * len(names), round(CANVAS[1] * k) + 18), (245, 245, 248, 255))
    for i, n in enumerate(names):
        im = Image.open(os.path.join(OUT, n)).convert('RGBA')
        im = im.resize((thumb_w, round(im.height * k)), Image.LANCZOS)
        sheet.alpha_composite(im, (i * thumb_w, 0))
    sheet.save(os.path.join(RAW, 'skin-sheet.png'))
    print('对照图 ->', os.path.join(RAW, 'skin-sheet.png'))


if __name__ == '__main__':
    main()
