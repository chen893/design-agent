#!/usr/bin/env python3
"""
trajectory.py — 把 messages.jsonl 压成单行轨迹，方便看 agent 做了什么。

用法:
    python3 scripts/trajectory.py <messages.jsonl>            # 输出到 stdout
    python3 scripts/trajectory.py <messages.jsonl> -o out.txt # 输出到文件
    python3 scripts/trajectory.py <messages.jsonl> --hide-sub  # 屏蔽 sub_agent 消息

规则:
- 每条 planItem 渲染成一行（换行/空白折叠为单空格，截断到 --max-len）
- Read/Write 的文件内容屏蔽：tool_calling 只保留路径；tool_result 只保留概要
  （Write 的 result 本身就是 "File created successfully..."，保留无害；Read 的
  result 是真正的文件内容，所以完全屏蔽）
- 其它 tool（Bash / TaskCreate / TaskUpdate / Agent / mcp__*）的 params/result
  也折叠成单行并截断，方便扫读
- thinking/text 的 reasoning/thought 折叠成单行
- sub_agent_message 默认保留一行；用 --hide-sub 可以整段跳过
"""

import argparse
import json
import sys
from pathlib import Path


DEFAULT_MAX_LEN = 240


def one_line(text, max_len=DEFAULT_MAX_LEN):
    """折叠所有换行/空白为单空格，截断到 max_len。"""
    if text is None:
        return ""
    s = " ".join(str(text).split())
    if len(s) > max_len:
        s = s[: max_len - 1] + "…"
    return s


def format_tool_call(item, max_len):
    """tool_calling: 输出 '<Name> <params摘要>'。Read/Write 只留路径。"""
    tc = item.get("toolCall") or {}
    name = tc.get("name") or "?"
    params = tc.get("params") or {}

    if name == "Read":
        path = params.get("file_path") or params.get("path") or "?"
        return f"  → Read      {path}"

    if name == "Write":
        path = params.get("file_path") or params.get("path") or "?"
        return f"  → Write     {path}  (content hidden)"

    # 其它 tool：把 params 渲染成单行
    parts = []
    for k, v in params.items():
        parts.append(f"{k}={one_line(v, max_len)}")
    return f"  → {name:<10s} " + " ".join(parts)


def format_tool_result(item, max_len):
    """tool_result: 输出 '<Name> ← <result 摘要>'。Read 的 result 完全屏蔽。"""
    tc = item.get("toolCall") or {}
    name = tc.get("name") or "?"
    result = tc.get("result") or ""
    status = tc.get("status") or ""

    if name == "Read":
        # Read 的 result 是真正的文件内容，直接屏蔽
        return "  ← Read      (content hidden)"

    # Write / 其它：result 通常很短（Bash 输出可能很长，但折叠+截断够用了）
    suffix = f" [{status}]" if status and status != "success" else ""
    return f"  ← {name:<10s} {one_line(result, max_len)}{suffix}"


def format_item(item, max_len, hide_sub):
    """把一个 planItem 渲染成一行。返回 None 表示应跳过。"""
    status = item.get("agentStatus") or "?"
    agent = item.get("agentDisplayName") or item.get("agentId") or ""

    # sub_agent_message 默认压一行；可选隐藏
    if status == "sub_agent_message":
        if hide_sub:
            return None
        kind = item.get("subAgentMessageKind") or "msg"
        text = item.get("thought") or item.get("reasoning") or ""
        if item.get("toolCall"):
            tc = item["toolCall"]
            text = f"{tc.get('name', '?')} " + one_line(tc.get("params") or {}, max_len)
        return f"  · [sub/{kind}] {one_line(text, max_len)}"

    # Agent tool 触发 sub_agent 派发
    if status == "sub_agent_dispatch":
        desc = item.get("subAgentCallDescription") or ""
        return f"  → Agent     {one_line(desc, max_len)}"

    # thinking / text：用 reasoning（fallback 到 thought）
    if status in ("thinking", "text"):
        text = item.get("reasoning") or item.get("thought") or ""
        return f"  · [{status}] {one_line(text, max_len)}"

    if status == "file_generated":
        gf = item.get("generatedFile") or {}
        path = gf.get("path") or "?"
        size = gf.get("size")
        suffix = f" ({size}B)" if size else ""
        return f"  ✎ generated {path}{suffix}"

    if status == "tool_calling":
        return format_tool_call(item, max_len)

    if status == "tool_result":
        return format_tool_result(item, max_len)

    # 兜底：把整条压成一行
    return f"  · [{status}] {one_line(item, max_len)}"


def trajectory_from_messages(messages, max_len, hide_sub):
    """遍历 messages，把每条 message 的 planItems 渲染出来。"""
    out = []
    for msg in messages:
        role = msg.get("role") or "?"
        # 顶层 message 的 content（user / 最终 assistant 答复）单独打头
        content = msg.get("content")
        if content:
            ts = msg.get("createdAt")
            ts_str = ""
            if isinstance(ts, (int, float)):
                # 毫秒时间戳 → HH:MM:SS
                from datetime import datetime, timezone
                ts_str = datetime.fromtimestamp(ts / 1000, tz=timezone.utc).strftime("%H:%M:%S ")
            tag = "USER" if role == "user" else "ASST"
            out.append(f"{ts_str}{tag} {one_line(content, max_len)}")

        for item in msg.get("planItems") or []:
            line = format_item(item, max_len, hide_sub)
            if line is not None:
                # 给 planItem 也加个时间戳前缀，便于看节奏
                ts = item.get("timestamp")
                prefix = ""
                if isinstance(ts, (int, float)):
                    from datetime import datetime, timezone
                    prefix = datetime.fromtimestamp(ts / 1000, tz=timezone.utc).strftime("%H:%M:%S ")
                out.append(prefix + line)
    return out


def main():
    p = argparse.ArgumentParser(description="把 messages.jsonl 压成单行轨迹")
    p.add_argument("input", type=Path, help="messages.jsonl 路径")
    p.add_argument("-o", "--output", type=Path, help="输出文件（默认 stdout）")
    p.add_argument("--max-len", type=int, default=DEFAULT_MAX_LEN,
                   help=f"每段摘要最大字符数（默认 {DEFAULT_MAX_LEN}）")
    p.add_argument("--hide-sub", action="store_true", help="隐藏 sub_agent 的消息")
    args = p.parse_args()

    messages = []
    with args.input.open("r", encoding="utf-8") as f:
        for ln, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                messages.append(json.loads(line))
            except json.JSONDecodeError as e:
                print(f"[warn] line {ln} 解析失败: {e}", file=sys.stderr)

    lines = trajectory_from_messages(messages, args.max_len, args.hide_sub)
    text = "\n".join(lines) + ("\n" if lines else "")

    if args.output:
        args.output.write_text(text, encoding="utf-8")
        print(f"[ok] wrote {len(lines)} lines to {args.output}", file=sys.stderr)
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()