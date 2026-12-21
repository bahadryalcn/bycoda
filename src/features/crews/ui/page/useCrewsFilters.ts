import { useState } from "react";
import type { CrewsStatusFilter, CrewsTeamsLayout } from "../../model/crewOverview";
import type { MembershipFilter } from "../CrewLibrarySearch";
export function useMemberFilters() {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [membership, setMembership] = useState<MembershipFilter>("all");
  return { query, setQuery, group, setGroup, membership, setMembership };
}

export function useTeamFilters() {
  const [layout, setLayout] = useState<CrewsTeamsLayout>("cards");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<CrewsStatusFilter>("all");
  return { layout, setLayout, query, setQuery, status, setStatus };
}
