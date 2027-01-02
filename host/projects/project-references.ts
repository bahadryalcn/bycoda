/** The columns of one table that name a project. */
export type ProjectColumns = {
  /** The cell is a project id. */
  ids?: readonly string[];
  /** The cell is JSON with project fields in it; see `rewriteProjectIds` for which fields count. */
  json?: readonly string[];
  /** The cell is a key such as `project:<id>`; see `rewriteProjectScope`. */
  scopes?: readonly string[];
};

const value: ProjectColumns = { json: ["value"] };
const payload: ProjectColumns = { json: ["payload"] };

/**
 * Every place in `host.db` that refers to a project. A merge of two projects rewrites these and
 * nothing else, so a new table or column that stores a project id has to be added here;
 * `project-references.test.ts` fails until it is. `sessions` is moved by the merge itself.
 */
export const PROJECT_REFERENCES: Readonly<Record<string, ProjectColumns>> = {
  // Sessions
  session_state: { ids: ["project_id"], json: ["summary"] },
  session_journal: { json: ["metadata"] },
  session_pin_receipts: { ids: ["project_id"] },
  session_queues: payload,
  composer_drafts: { json: ["draft_json"] },
  side_threads: { json: ["state"] },
  orchestration_runs: { json: ["state"] },
  approval_relay: { json: ["entry"] },
  // Projects and Host settings
  opened_projects: { ids: ["project_id"] },
  host_settings: { scopes: ["key"], json: ["value"] },
  metadata: value,
  mcp_tokens: value,
  mcp_oauth_grants: { ids: ["project_id"] },
  mcp_oauth_tokens: { ids: ["project_id"] },
  push_devices: { json: ["settings"] },
  remote_inbox_jobs: { json: ["operation_json", "result_json"] },
  desktop_command_delivery: { json: ["delivery"] },
  desktop_control_receipts: value,
  // Tasks, goals, sprints and other work
  tasks: value,
  task_history: { ids: ["project_id"], json: ["task"] },
  task_run_budget_ledger: value,
  goals: value,
  stewards: value,
  sprints: value,
  sprint_goal_contexts: value,
  sprint_intent_failures: value,
  sprint_ledger: value,
  sprint_planning: value,
  sprint_receipts: { json: ["payload", "result"] },
  sprint_reports: value,
  sprint_sources: value,
  sprint_task_snapshots: value,
  work_queue: value,
  work_history: value,
  work_helper_runs: value,
  room_work_invocations: value,
  crew_runs_v2: { ids: ["project_id"], json: ["payload"] },
  // Automations
  automations: value,
  automation_runs: value,
  automation_dispatches: { json: ["definition"] },
  automation_proposals: { json: ["input", "result"] },
  automation_events: { ids: ["project_id"], json: ["data"] },
  automation_event_outbox: { ids: ["project_id"], json: ["data"] },
  automation_github_cursors: { ids: ["project_id"] },
  // Workspaces and pull requests
  managed_workspaces: { ids: ["project_id"], json: ["payload"] },
  workspace_policies: { ids: ["project_id"], json: ["payload"] },
  workspace_feature_claims: { ids: ["project_id"], json: ["payload"] },
  workspace_operations: payload,
  workspace_execution_activities: payload,
  workspace_execution_reservations: payload,
  workspace_bootstrap_receipts: value,
  workspace_mutation_receipts: { json: ["response"] },
  compact_workspace_receipts: { json: ["response"] },
  pull_request_links: { ids: ["project_id"], json: ["watch_json", "ended_json"] },
  pull_request_settings: { ids: ["scope"] },
  // Assistant
  assistant_action_journal: value,
  assistant_activity: value,
  assistant_background_effect: value,
  assistant_chief_reads: value,
  assistant_job_deletion_history: value,
  assistant_job_deletions: value,
  assistant_jobs: value,
  assistant_manual_supervision: value,
  assistant_manual_supervision_history: value,
  assistant_memory: value,
  assistant_messages: value,
  assistant_notetrash: value,
  assistant_observation_consumers: { scopes: ["scope"] },
  assistant_observation_events: { json: ["project_ids"] },
  assistant_observation_project_pages: { ids: ["project_id"] },
  assistant_owner_question_receipts: value,
  assistant_owner_questions: { json: ["value", "source"] },
  assistant_profile: value,
  assistant_quick_automations: value,
  assistant_quick_jobs: value,
  assistant_request_tombstones: { scopes: ["request_key"] },
  assistant_runtime: value,
  assistant_session_receipts: value,
  assistant_summary_artifacts: value,
  assistant_summary_intents: value,
  assistant_summary_states: value,
  assistant_threads: { scopes: ["request_key"], json: ["value"] },
  assistant_voice_context_versions: value,
  assistant_voice_contexts: value,
  assistant_voice_disclosures: value,
  assistant_voice_generations: value,
  assistant_worker_recovery: value,
  assistant_workspace_owner: value,
  push_assistant_operations: { json: ["source"] },
  // Social
  social_ai_actions: value,
  social_audit: value,
  social_enrollments: value,
  social_interactions: value,
  social_jobs: value,
  social_jobs_cold: value,
  social_media_operations: { json: ["result"] },
  social_occurrences: value,
  social_peer_identities: value,
  social_peers: value,
  social_programs: value,
  social_receipts: value,
  social_records: value,
  social_settings: value,
};
