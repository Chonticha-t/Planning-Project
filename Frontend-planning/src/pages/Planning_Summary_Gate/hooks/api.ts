import { getApiBaseUrl } from "@/utils/apiConfig";

export const API_BASE_URL = getApiBaseUrl();

// 📋 Cards, matrix, chart and paged table of the selected Process Group
export const PLANNING_SUMMARY_GATE_VIEW_API = `${API_BASE_URL}/planning_summary_gate/view`;

// 📅 Working-day calendar (each shift)
export const PLANNING_SUMMARY_GATE_CALENDAR_API = `${API_BASE_URL}/planning_summary_gate/calendar`;

