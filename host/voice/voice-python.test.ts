import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { localVoicePython } from "./voice-python";

// Execute the actual worker function without importing numpy/Whisper, loading a
// model, downloading anything or opening a microphone. Python is optional on
// development machines; missing Python is an explicit skipped check.
const python = process.platform === "win32" ? "python" : "python3";
const available = spawnSync(python, ["--version"], { windowsHide: true }).status === 0;
it.skipIf(!available)(
  "defers huggingface_hub and turn mel initialization and bounds the CUDA DLL probe",
  () => {
    const result = spawnSync(
      python,
      [
        "-c",
        String.raw`
import ast, sys
source = sys.stdin.read()
tree = ast.parse(source)
# huggingface_hub must not be imported eagerly at top level of the startup try block.
startup_try = next(n for n in tree.body if isinstance(n, ast.Try))
top_imports = [
    n.module for n in startup_try.body
    if isinstance(n, ast.ImportFrom)
]
assert 'huggingface_hub' not in top_imports, f'eager import found: {top_imports}'
# TURN_MEL must not be computed eagerly at module top level.
top_assigns = [
    t.id for n in tree.body if isinstance(n, ast.Assign)
    for t in n.targets if isinstance(t, ast.Name)
]
assert 'TURN_MEL' not in top_assigns, 'TURN_MEL should be initialized lazily'
# CUDA smoke-test decode must disable previous-text conditioning, VAD, and cap max_new_tokens.
assert 'condition_on_previous_text=False' in source
assert 'max_new_tokens' in source
cuda = next(n for n in startup_try.body if isinstance(n, ast.Try) and 'no-cuda' in ast.unparse(n))
assert ast.unparse(cuda).index('no-cuda') < ast.unparse(cuda).index('turbo =')
`,
      ],
      { input: localVoicePython, encoding: "utf8", windowsHide: true, timeout: 10000 },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  },
);

it.skipIf(!available)(
  "defers the optional turn model until a pause and caches success or failure",
  () => {
    const result = spawnSync(
      python,
      [
        "-c",
        String.raw`
import ast, sys, types
tree = ast.parse(sys.stdin.read())
load = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'load_turn')
calls = []
def create(path, **kwargs):
    calls.append(path)
    if path == 'bad': raise ValueError()
    return object()
sys.modules['onnxruntime'] = types.SimpleNamespace(SessionOptions=types.SimpleNamespace,
    ExecutionMode=types.SimpleNamespace(ORT_SEQUENTIAL=0), InferenceSession=create)
scope = dict(turn=None, turn_path='ok')
exec(compile(ast.Module(body=[load], type_ignores=[]), '<voice-worker>', 'exec'), scope)
assert not calls
assert scope['load_turn']() is not None
assert scope['load_turn']() is scope['turn']
scope.update(turn=None, turn_path='bad')
assert scope['load_turn']() is None and scope['load_turn']() is None
assert calls == ['ok', 'bad']
`,
      ],
      { input: localVoicePython, encoding: "utf8", windowsHide: true, timeout: 10000 },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  },
);

const harness = String.raw`
import ast, json, math, sys
from types import SimpleNamespace
request = json.load(sys.stdin)
tree = ast.parse(request['worker'])
function = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'accepted_transcript')
scope = {'math': math}
exec(compile(ast.Module(body=[function], type_ignores=[]), '<voice-worker>', 'exec'), scope)
results = []
for case in request['cases']:
    segments = [SimpleNamespace(**segment) for segment in case]
    results.append(scope['accepted_transcript'](iter(segments)))
# Malformed/non-finite decoder confidence must never authorize a transcript.
for field in ['no_speech_prob', 'avg_logprob', 'compression_ratio']:
    for value in [float('nan'), float('inf'), -float('inf')]:
        segment = SimpleNamespace(text='stop', no_speech_prob=0.01, avg_logprob=-0.1, compression_ratio=1.0)
        setattr(segment, field, value)
        assert scope['accepted_transcript'](iter([segment])) == ''
print(json.dumps(results))
`;

const languageHarness = String.raw`
import ast, base64, io, json, sys, time
from types import SimpleNamespace
request = json.load(sys.stdin)
tree = ast.parse(request['worker'])
loop = next(node for node in tree.body if isinstance(node, ast.For))
for case in request['cases']:
    calls = []
    def transcribe(audio, **options):
        language = options.get('language')
        if case.get('vocabulary'):
            calls.append([language, options.get('hotwords')])
        elif case.get('device'):
            calls.append([language, options.get('temperature')])
        else:
            calls.append([language, options.get('beam_size'), bool(options.get('hotwords'))] if case.get('details') else language)
        return [], SimpleNamespace(language=language or 'en', language_probability=case['confidence'])
    scope = dict(sys=sys, json=json, base64=base64, time=time, load_turn=lambda: None, HOTWORDS='code',
                 np=SimpleNamespace(frombuffer=lambda *a, **k: SimpleNamespace(astype=lambda *a: 0), float32=float),
                 model=SimpleNamespace(transcribe=transcribe), accepted_transcript=lambda segments: '',
                 device=case.get('device', 'cuda'),
                 config=dict(dictationLanguage=case.get('dictationLanguage')))
    payload = dict(id='id', audio=base64.b64encode(bytes(case.get('bytes', 3200))).decode(), **case['params'])
    sys.stdin = io.StringIO(json.dumps(payload) + '\n')
    output = io.StringIO()
    sys.stdout = output
    exec(compile(ast.Module(body=[loop], type_ignores=[]), '<voice-worker>', 'exec'), scope)
    sys.stdout = sys.__stdout__
    print(json.dumps([calls, json.loads(output.getvalue()).get('language')]))
`;

it.skipIf(!available)(
  "forces the conversation lock on the first decode and preserves legacy hints",
  () => {
    const cases = [
      { params: { language: "en", languageLock: "tr" }, dictationLanguage: "de", confidence: 0.99 },
      { params: { language: "tr", languageLock: "tr", endpoint: true }, confidence: 0.99 },
      { params: { language: "tr" }, confidence: 0.99 },
      { params: { language: "tr" }, confidence: 0.5 },
      { params: { language: "tr" }, dictationLanguage: "de", confidence: 0.5 },
      { params: {}, confidence: 0.5 },
      { params: { languageLock: "tr" }, confidence: 1, details: true, bytes: 37280 },
      { params: { languageLock: "tr" }, confidence: 1, details: true, bytes: 64002 },
      { params: { language: "tr" }, confidence: 1, details: true, bytes: 37280 },
      { params: { languageLock: "tr", wakeWords: "Arif, Hey" }, confidence: 1, vocabulary: true },
      { params: { language: "fr", wakeWords: "Émile, Salut" }, confidence: 0.5, vocabulary: true },
      { params: { language: "en" }, confidence: 1, vocabulary: true },
      // One decode on a CPU: retries of unclear speech answer a minute too late.
      { params: { languageLock: "tr" }, confidence: 1, device: "cpu" },
      { params: { languageLock: "tr" }, confidence: 1, device: "cuda" },
    ];
    const result = spawnSync(python, ["-X", "utf8", "-c", languageHarness], {
      input: JSON.stringify({ worker: localVoicePython, cases }),
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([
      [["tr"], "tr"],
      [["tr"], "tr"],
      [[null], "en"],
      [[null, "tr"], "tr"],
      [["de"], "de"],
      [[null], "en"],
      [[["tr", 5, false]], "tr"],
      [[["tr", 1, true]], "tr"],
      [[[null, 1, true]], "en"],
      [[["tr", "Arif, Hey"]], "tr"],
      [
        [
          [null, "Émile, Salut"],
          ["fr", "Émile, Salut"],
        ],
        "fr",
      ],
      [[[null, "code"]], "en"],
      [[["tr", 0]], "tr"],
      [[["tr", null]], "tr"],
    ]);
  },
);

function segment(text: string, overrides: Record<string, number> = {}) {
  return {
    text,
    no_speech_prob: 0.01,
    avg_logprob: -0.2,
    compression_ratio: 1,
    ...overrides,
  };
}
function transcribe(cases: ReturnType<typeof segment>[][]): string[] {
  const result = spawnSync(python, ["-X", "utf8", "-c", harness], {
    input: JSON.stringify({ worker: localVoicePython, cases }),
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
}

describe.skipIf(!available)("local Whisper final-result admission", () => {
  it("rejects uncertain non-speech and failed final decodes rather than exposing invented commands", () => {
    expect(
      transcribe([
        [],
        [segment("submit work", { no_speech_prob: 0.65 })],
        [segment("stop", { avg_logprob: -1.5 })],
        [segment("Thank you. Thank you.", { compression_ratio: 3 })],
        [segment("stop", { no_speech_prob: 0.6 })],
        [segment("stop", { no_speech_prob: -0.1 })],
      ]),
    ).toEqual(["", "", "", "", "", ""]);
  });

  it("preserves confident short Turkish/English speech without splicing uncertain clauses", () => {
    const words = ["evet", "hayır", "dur", "yes", "no", "stop"];
    expect(transcribe(words.map((word) => [segment(word)]))).toEqual(words);
    expect(
      transcribe([
        [
          segment(" Merhaba. "),
          segment("invented", { avg_logprob: -2 }),
          segment(" Test çalışıyor. "),
        ],
        [segment("Hello. The test works.", { avg_logprob: -1, compression_ratio: 2.4 })],
      ]),
    ).toEqual(["", "Hello. The test works."]);
  });
});
