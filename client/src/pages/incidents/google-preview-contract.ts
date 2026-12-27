export type GooglePreview = {
  accountId: string; incidentId: string; planHash: string; previewHash: string;
  provider: "google_calendar"; state: "review_only"; externalWrites: false;
  authorizationAvailable: false; scopeGranted: false;
  requiredScope: "https://www.googleapis.com/auth/calendar.events";
  reservationCreated: false; providerReceipt: null;
  eventPreview: {
    summary: string; startUtc: string; endUtc: string; status: "provider_assigned";
    calendarTarget: "primary"; availability: "free"; notifications: "none";
    defaultReminders: false; conference: false; visibility: "private"; attendees: [];
  };
};

type Expected = Pick<GooglePreview, "accountId" | "incidentId" | "planHash"> &
  Pick<GooglePreview["eventPreview"], "startUtc" | "endUtc">;

export function checkedGooglePreview(value: unknown, expected: Expected): GooglePreview {
  const obj = value as GooglePreview | null;
  const event = obj?.eventPreview;
  if (!obj || !event || obj.accountId !== expected.accountId || obj.incidentId !== expected.incidentId ||
      obj.planHash !== expected.planHash || typeof obj.previewHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(obj.previewHash) || obj.provider !== "google_calendar" ||
      obj.state !== "review_only" || obj.authorizationAvailable !== false || obj.scopeGranted !== false ||
      obj.requiredScope !== "https://www.googleapis.com/auth/calendar.events" ||
      obj.reservationCreated !== false || obj.externalWrites !== false || obj.providerReceipt !== null ||
      event.summary !== "Base64 Ops incident follow-up" || event.startUtc !== expected.startUtc ||
      event.endUtc !== expected.endUtc || event.status !== "provider_assigned" ||
      event.calendarTarget !== "primary" || event.availability !== "free" ||
      event.notifications !== "none" || event.defaultReminders !== false ||
      event.conference !== false || event.visibility !== "private" ||
      !Array.isArray(event.attendees) || event.attendees.length !== 0) {
    throw Error("The reviewed handoff changed. No Google event was created.");
  }
  return obj;
}
