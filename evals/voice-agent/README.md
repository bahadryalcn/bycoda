# Voice assistant evaluation

Measures general ability on many unrelated requests. Two sets, both scored in code:

| Set      | Question                                                                                   | Cases              | What is real                                                                                                       | What is simulated                                     |
| -------- | ------------------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Talker   | Does the voice delegate, stop, stay silent, ask or answer?                                 | `talkerCases.ts`   | Session payload, instructions, tools, recap, provider                                                              | Speech: the words go in as text, no tool is run       |
| Operator | Is the request carried out, and does a reported value come from the place the owner named? | `operatorCases.ts` | The turn (`runRoomManagementTurn`), dispatcher, validation, tool search, desktop tools and `operate`, reply prompt | The driver below the desktop tools, Bycoda's services |

## Rules for cases

- Score the end state, never the wording. A request may be solved by any route.
- Values are ones that arithmetic or guessing gets wrong: the calculator is off by a few, the
  converter keeps a hidden rate and fee. A value counts only when the model read it in a result.
- Every operator case has a `solution`. The deterministic test plays it, so a case that cannot be
  solved with the tools as they are fails there and not in a paid run. The test also proves that a
  claim without work fails.
- `heldOut` cases check that a change generalizes. Never read their runs while changing a prompt or
  a tool description, and never add an example that resembles them.
- Do not fix the product for one case. A failure points to a general cause or to nothing.
- Names, files, mail and sites are invented. Cases hold no phone numbers or addresses as expected
  values, because the desktop tools mask them.

## Deterministic test

`voiceAgent.test.ts` tests the simulator, all solutions and the scoring without a model. It runs
with the other files in `evals/`:

```sh
pnpm exec vp test run --config evals/vitest.config.ts evals/voice-agent
```

## Run with real models

This spends the owner's quota, so it needs the owner's word for that run. It never starts by
itself: no suite includes `live.ts`, and without the variables below it stops before the first call.

```sh
VOICE_EVAL_LIVE=1 VOICE_EVAL_CASES=talker:volume,operator:timer \
  pnpm exec vp test run --config evals/voice-agent/live.config.mjs
```

| Variable               | Default        | Meaning                                                                    |
| ---------------------- | -------------- | -------------------------------------------------------------------------- |
| `VOICE_EVAL_CASES`     | required       | `talker`, `operator` or single cases such as `operator:timer`, with commas |
| `VOICE_EVAL_HELD_OUT`  | off            | `1` adds the held-out cases to a whole set                                 |
| `VOICE_EVAL_MAX`       | `10`           | Refuses to start with more cases                                           |
| `VOICE_EVAL_MODEL`     | `claude:haiku` | Model of the operator, `claude:` or `codex:`                               |
| `VOICE_EVAL_EFFORT`    | `low`          | Its effort                                                                 |
| `VOICE_EVAL_TOKEN_CAP` | `100000`       | Its allowance for one request. A new profile starts with 8,000             |
| `VOICE_EVAL_VOICE`     | `xai`          | Voice provider, `xai` or `openai`                                          |

At most three cases run at once, once each and without a retry. A talker turn ends after 45 seconds
and an operator case after three minutes. The exit code says whether the run was complete, not
whether the cases passed. Each line and the report under `temp/verification/voice-evals/` give pass
or fail with the reasons, the calls, the time to the first action and the total time.

The run uses its own Host database and attachment folder in the system's temporary folder and signs
in with the provider login of this computer. It never opens the Host's data, the real desktop or an
account. The operator model is an assumption: the owner's own choice is in the Host's data, which
this run does not read.

## Limits

- Text stands for speech, so mishearing, tone, timing and background sound are not measured. The
  stop word that the application itself recognizes in a transcript is not measured either.
- The simulated computer answers at once, shows clean text and has no focus theft or slow windows.
- A few cases vary with the model's luck. Compare rates of a set, not one case of one run.
