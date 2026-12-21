"""把 App 的表情动作 id 映射成 TTS 的语气。

CosyVoice2 用 instruct2 的自然语言指令 + 轻微语速变化；
edge-tts 兜底时用 rate / volume / pitch 做近似。
"""

STYLE_INSTRUCTIONS = {
    "happy": "用开心、轻快、兴奋的语气说这句话<|endofprompt|>",
    "shy": "用害羞、小声、不好意思的语气说这句话<|endofprompt|>",
    "love": "用喜欢、温柔、甜甜的语气说这句话<|endofprompt|>",
    "scared": "用害怕、紧张、小声的语气说这句话<|endofprompt|>",
    "angry": "用生气、傲娇、有点凶的语气说这句话<|endofprompt|>",
    "surprised": "用惊喜、意外的语气说这句话<|endofprompt|>",
    "expect": "用期待、开心、充满希望的语气说这句话<|endofprompt|>",
}

STYLE_SPEEDS = {
    "idle": 1.0,
    "happy": 1.06,
    "shy": 0.92,
    "love": 0.98,
    "scared": 1.05,
    "angry": 1.06,
    "surprised": 1.03,
    "expect": 0.98,
}

STYLE_EDGE = {
    "idle": {},
    "happy": {"rate": "+8%", "pitch": "+4Hz"},
    "shy": {"rate": "-4%", "volume": "-20%", "pitch": "+1Hz"},
    "love": {"pitch": "+2Hz"},
    "scared": {"rate": "+8%", "volume": "-10%", "pitch": "+2Hz"},
    "angry": {"rate": "+6%", "pitch": "+3Hz"},
    "surprised": {"rate": "+8%", "pitch": "+5Hz"},
    "expect": {"pitch": "+2Hz"},
}
