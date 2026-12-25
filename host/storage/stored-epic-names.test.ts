import { describe, expect, it } from "vitest";
import { fromStoredRow, toStoredParams } from "./stored-epic-names";

describe("stored epic names", () => {
  it("writes epic keys under their stored goal names and reads them back", () => {
    const sql = "INSERT INTO tasks(id,value) VALUES(?,?)";
    const value = JSON.stringify({ id: "t", epicId: "e", note: 'say "epicId": here' });
    const [, stored] = toStoredParams(sql, ["t", value]);
    expect(JSON.parse(String(stored))).toEqual({
      id: "t",
      goalId: "e",
      note: 'say "epicId": here',
    });
    expect(JSON.parse(fromStoredRow(sql, { value: stored }).value as string)).toEqual(
      JSON.parse(value),
    );
  });

  it("maps assistant job and plural keys and leaves other columns alone", () => {
    const row = fromStoredRow("SELECT value, n FROM assistant_jobs", {
      value: '{"goalId":"g","goalIds":["g"],"goalMissingTicks":2,"goal":"sprint focus"}',
      n: 3,
    });
    expect(JSON.parse(row.value)).toEqual({
      epicId: "g",
      epicIds: ["g"],
      epicMissingTicks: 2,
      goal: "sprint focus",
    });
    expect(row.n).toBe(3);
  });

  it("maps the epic snapshot of an assistant job deletion record", () => {
    const sql = "SELECT value FROM assistant_job_deletions WHERE job_id=?";
    const row = fromStoredRow(sql, { value: '{"selection":{"goal":{"id":"g"},"goalValue":"{}"}}' });
    expect(JSON.parse(row.value)).toEqual({ selection: { epic: { id: "g" }, epicValue: "{}" } });
    const params = ["j", row.value];
    expect(toStoredParams(sql, params)[1]).toBe(
      '{"selection":{"goal":{"id":"g"},"goalValue":"{}"}}',
    );
  });

  it("leaves keys that only start like a renamed one alone", () => {
    const sql = "UPDATE tasks SET value=?";
    const text = '{"epicIdea":1,"epic":2,"epicIds":[],"epicId":"e"}';
    expect(toStoredParams(sql, [text])[0]).toBe(
      '{"epicIdea":1,"epic":2,"goalIds":[],"goalId":"e"}',
    );
  });

  it("returns the same params when nothing is renamed", () => {
    const params = ["a", 1, null];
    expect(toStoredParams("UPDATE tasks SET value=?", params)).toBe(params);
  });
});
