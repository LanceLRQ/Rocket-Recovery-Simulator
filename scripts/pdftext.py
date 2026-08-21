"""极简 PDF 文本抽取：解开 FlateDecode 流，取 Tj/TJ 操作符里的字符串。

存在的理由：本机没有 poppler / pdftotext，而 docs/references/ 下的论文需要逐句核对
（docs/07 的 [已读原文] 标记要求真的读过正文）。纯标准库，无需安装任何东西。

    python3 scripts/pdftext.py <file.pdf>              # 全文导出到 stdout
    python3 scripts/pdftext.py <file.pdf> "<正则>"      # 只打印命中行及上下文各 2 行

⚠️ 不还原排版：空格常常丢失（"landingstability"），连字与私有字体编码会变成 `002c`
`050` 这类残码。**够用来定位和逐句核对，不够用来整段引用**——引用前先人工把词断开。
10 MB 级的文件单次要跑一两分钟，从 Bash 调用时走后台。
"""
import re
import sys
import zlib


def decode_streams(data: bytes):
    out = []
    for m in re.finditer(rb"stream\r?\n", data):
        start = m.end()
        end = data.find(b"endstream", start)
        if end < 0:
            continue
        raw = data[start:end]
        try:
            out.append(zlib.decompress(raw))
        except zlib.error:
            try:
                out.append(zlib.decompressobj().decompress(raw))
            except zlib.error:
                pass
    return out


ESCAPES = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f"}


def unescape(s: bytes) -> bytes:
    out = bytearray()
    i = 0
    while i < len(s):
        c = s[i : i + 1]
        if c == b"\\" and i + 1 < len(s):
            nxt = s[i + 1 : i + 2]
            out += ESCAPES.get(nxt, nxt)
            i += 2
        else:
            out += c
            i += 1
    return bytes(out)


STR_RE = re.compile(rb"\((?:\\.|[^\\()])*\)", re.S)
HEX_RE = re.compile(rb"<([0-9A-Fa-f\s]+)>")


def text_of(stream: bytes) -> str:
    parts = []
    for m in re.finditer(rb"BT(.*?)ET", stream, re.S):
        block = m.group(1)
        chunks = []
        for tok in re.finditer(rb"\[(.*?)\]\s*TJ|((?:\(|<).*?(?:\)|>))\s*Tj|T\*|\bTd\b|\bTD\b", block, re.S):
            if tok.group(1) is not None:
                body = tok.group(1)
                for s in STR_RE.finditer(body):
                    chunks.append(unescape(s.group(0)[1:-1]))
                for h in HEX_RE.finditer(body):
                    hx = re.sub(rb"\s", b"", h.group(1))
                    chunks.append(bytes.fromhex(hx.decode()))
            elif tok.group(2) is not None:
                s = tok.group(2)
                if s.startswith(b"("):
                    chunks.append(unescape(s[1:-1]))
                else:
                    hx = re.sub(rb"\s", b"", s[1:-1])
                    try:
                        chunks.append(bytes.fromhex(hx.decode()))
                    except ValueError:
                        pass
            else:
                chunks.append(b" ")
        if chunks:
            parts.append(b"".join(chunks).decode("latin-1"))
    return "\n".join(parts)


def main():
    path = sys.argv[1]
    data = open(path, "rb").read()
    pages = decode_streams(data)
    text = "\n".join(text_of(p) for p in pages)
    text = text.replace("\x00", "")
    if len(sys.argv) > 2:
        pat = re.compile(sys.argv[2], re.I)
        lines = text.split("\n")
        for i, ln in enumerate(lines):
            if pat.search(ln):
                lo, hi = max(0, i - 2), min(len(lines), i + 3)
                print(f"--- @{i} ---")
                print("\n".join(x.strip() for x in lines[lo:hi] if x.strip()))
    else:
        sys.stdout.write(text)


main()
