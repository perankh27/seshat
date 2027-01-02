export type EntityKind = "object" | "type" | "predicate";
export type ValueType =
  | "number"
  | "text"
  | "boolean"
  | "entity_ref"
  | "date"
  | "time"
  | "datetime"
  | "url"
  | "email"
  | "phone"
  | "rating"
  | "select"
  | "multi_select";

export interface SelectOption {
  label: string;
  color?: string | null;
}

export interface SavedTypeView {
  id: string;
  name: string;
  icon: string;
  typeId: string;
  viewMode: "table" | "kanban" | "cards";
  query: string;
  filterPred: string;
  filterVal: string;
  sortCol: string;
  sortDir: "asc" | "desc";
  kanbanPredId?: string | null;
  visiblePredIds?: string[] | null;
  pinnedInSidebar: boolean;
}
export type TemporalMode = "snapshot" | "fixed" | "timeseries" | "cumulative" | "event";

export interface Entity {
  id: string;
  kind: EntityKind;
  title: string;
  icon: string;
  color: string | null;
  docJson: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

export interface EntityRevision {
  opId: string;
  entityId: string;
  createdAt: string;
  updatedAt: string;
  deviceId: string;
  isCurrentDevice: boolean;
  title: string;
  icon: string;
  docJson: Record<string, unknown>;
  plainText: string;
  charCount: number;
  lineCount: number;
  deltaChars: number;
}

export interface EntityConflictBranch {
  opId: string;
  deviceId: string;
  isCurrentDevice: boolean;
  createdAt: string;
  updatedAt: string;
  title: string;
  docJson: Record<string, unknown>;
  plainText: string;
}

export interface EntityConflict {
  entityId: string;
  conflictCount: number;
  baseOpId: string | null;
  basePlainText: string;
  mergedDocJson: Record<string, unknown>;
  branches: EntityConflictBranch[];
}

export interface EntityRefBadge {
  id: string;
  title: string;
  icon: string;
  color: string | null;
}

export interface EntityListItem {
  id: string;
  kind: EntityKind;
  title: string;
  icon: string;
  color: string | null;
  types: EntityRefBadge[];
  factCount: number;
  updatedAt: string;
  hasConflict?: boolean;
}

export interface PredicateDef {
  id: string;
  title: string;
  icon: string;
  color: string | null;
  slug: string;
  valueType: ValueType;
  temporalMode: TemporalMode;
  unit: string | null;
  defaultForTypeId: string | null;
  defaultForTypeIds: string[];
  targetTypeId: string | null;
  targetTypeIds?: string[];
  formula?: string | null;
  inverseLabel?: string | null;
  cardinality?: "one" | "many" | string | null;
  showAsTab?: boolean;
  hideWhenEmpty?: boolean;
  options?: SelectOption[];
}

export interface Fact {
  id: string;
  subjectId: string;
  predicateId: string;
  valueNumber: number | null;
  valueText: string | null;
  valueBool: boolean | null;
  valueEntityId: string | null;
  observedAt: string;
  recordedAt: string;
  note: string | null;
  metaJson: Record<string, unknown>;
  retractedAt: string | null;
  supersedesFactId: string | null;
}

export interface SeriesPoint {
  factId: string;
  observedAt: string;
  value: number;
  note: string | null;
}

export interface DailyBucket {
  date: string;
  sum: number;
  count: number;
}

export interface PropertySummary {
  predicate: PredicateDef;
  latestFact: Fact | null;
  previousFact: Fact | null;
  delta: number | null;
  deltaPct: number | null;
  todaySum: number | null;
  minValue: number | null;
  maxValue: number | null;
  avgValue: number | null;
  totalCount: number;
  sparkline: SeriesPoint[];
  dailyBuckets: DailyBucket[];
  recentFacts: Fact[];
}

export interface EntityDetail {
  entity: Entity;
  types: EntityRefBadge[];
  properties: PropertySummary[];
  recentEvents: TimelineEntry[];
  backlinks: BacklinkItem[];
  outgoingLinks: EntityRefBadge[];
  attachments: AttachmentMeta[];
  conflict?: EntityConflict | null;
}

export interface TimelineEntry {
  fact: Fact;
  subject: EntityRefBadge;
  predicate: PredicateDef;
  valueEntity: EntityRefBadge | null;
}

export interface QuickCapturePreview {
  raw: string;
  subject: EntityRefBadge | null;
  predicate: PredicateDef | null;
  valueNumber: number | null;
  valueText: string | null;
  observedAt: string;
  note: string | null;
  ready: boolean;
  hint: string;
}

export interface TypeTablePropertyValue {
  predicateId: string;
  valueNumber: number | null;
  valueText: string | null;
  valueBool: boolean | null;
  valueEntityId: string | null;
  valueEntityTitle: string | null;
  valueEntityIcon: string | null;
  observedAt: string;
}

export interface TypeDatabaseRow {
  entityId: string;
  title: string;
  icon: string;
  updatedAt: string;
  factCount: number;
  hasConflict: boolean;
  otherTypes: EntityRefBadge[];
  values: Record<string, TypeTablePropertyValue>;
}

export interface TypeDatabaseView {
  typeId: string;
  predicates: PredicateDef[];
  rows: TypeDatabaseRow[];
}

export interface WorkspaceOverview {
  entities: EntityListItem[];
  types: EntityRefBadge[];
  predicates: PredicateDef[];
  archivedEntities: EntityListItem[];
  archivedTypes: EntityRefBadge[];
  archivedPredicates: PredicateDef[];
  trashedCount?: number;
}

export interface TrashedEntityItem {
  id: string;
  kind: EntityKind;
  title: string;
  icon: string;
  color: string | null;
  types: EntityRefBadge[];
  deletedAt: string;
  updatedAt: string;
  factCount: number;
  attachmentCount: number;
  daysRemaining: number;
}

export interface ZipRestorePreview {
  format: string;
  exportedAt: string | null;
  totalTypes: number;
  newTypes: number;
  totalPredicates: number;
  newPredicates: number;
  totalEntities: number;
  newEntities: number;
  totalFacts: number;
  newFacts: number;
  totalAttachments: number;
  newAttachments: number;
}

export interface ZipRestoreResult {
  typesRestored: number;
  predicatesRestored: number;
  entitiesRestored: number;
  entitiesUpdated: number;
  factsRestored: number;
  attachmentsRestored: number;
  skipped: number;
}

export interface TimelineFilter {
  entityId?: string;
  predicateId?: string;
  from?: string;
  to?: string;
  query?: string;
  limit?: number;
}

export type SearchHitKind = "entity" | "fact" | "attachment";

export interface SearchHit {
  kind: SearchHitKind;
  entityId: string;
  entityTitle: string;
  entityIcon: string;
  factId: string | null;
  predicateTitle: string | null;
  predicateIcon: string | null;
  snippet: string;
  timestamp: string;
}

export type BacklinkSourceKind = "doc" | "fact";

export interface BacklinkItem {
  sourceEntity: EntityRefBadge;
  sourceKind: BacklinkSourceKind;
  factId: string | null;
  predicate: PredicateDef | null;
  snippet: string;
  timestamp: string;
}

export interface AttachmentMeta {
  id: string;
  entityId: string;
  factId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  note: string | null;
  extractedText?: string | null;
  createdAt: string;
}

export interface OcrAttachmentResult {
  attachment: AttachmentMeta;
  text: string;
  method: string;
}

export interface AttachmentData {
  meta: AttachmentMeta;
  dataBase64: string;
}

export interface AddAttachmentInput {
  entityId: string;
  factId?: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
  note?: string;
}

export interface CreateEntityInput {
  kind: EntityKind;
  title: string;
  icon?: string;
  color?: string;
  typeIds?: string[];
  docJson?: Record<string, unknown>;
}

export interface UpdateEntityInput {
  id: string;
  title?: string;
  icon?: string;
  color?: string;
  docJson?: Record<string, unknown>;
  archived?: boolean;
}

export interface CreatePredicateInput {
  title: string;
  slug?: string;
  icon?: string;
  color?: string;
  valueType: ValueType;
  temporalMode: TemporalMode;
  unit?: string;
  defaultForTypeId?: string;
  defaultForTypeIds?: string[];
  targetTypeId?: string;
  targetTypeIds?: string[];
  formula?: string;
  inverseLabel?: string;
  cardinality?: "one" | "many" | string;
  showAsTab?: boolean;
  hideWhenEmpty?: boolean;
  options?: SelectOption[];
}

export interface UpdatePredicateInput {
  id: string;
  title?: string;
  slug?: string;
  icon?: string;
  color?: string;
  valueType?: ValueType;
  temporalMode?: TemporalMode;
  unit?: string;
  defaultForTypeId?: string;
  defaultForTypeIds?: string[];
  targetTypeId?: string;
  targetTypeIds?: string[];
  formula?: string;
  inverseLabel?: string;
  cardinality?: "one" | "many" | string;
  showAsTab?: boolean;
  hideWhenEmpty?: boolean;
  options?: SelectOption[];
  archived?: boolean;
}

export interface RecordFactInput {
  subjectId: string;
  predicateId: string;
  valueNumber?: number;
  valueText?: string;
  valueBool?: boolean;
  valueEntityId?: string;
  observedAt?: string;
  note?: string;
  metaJson?: Record<string, unknown>;
  supersedesFactId?: string;
}

export interface UpdateFactInput {
  factId: string;
  valueNumber?: number | null;
  valueText?: string | null;
  valueBool?: boolean | null;
  valueEntityId?: string | null;
  observedAt?: string | null;
  note?: string | null;
}

export interface SyncConfig {
  serverUrl: string;
  lanUrl: string;
  token: string;
  autoSync: boolean;
}

export interface SyncStatus {
  deviceId: string;
  serverUrl: string;
  lanUrl: string;
  hasToken: boolean;
  autoSync: boolean;
  pendingOps: number;
  lastPulledSeq: number;
  lastSyncAt: string | null;
  lastError: string | null;
  activeEndpoint: string | null;
}

export interface SyncRunResult {
  pushed: number;
  pulled: number;
  latestSeq: number;
  syncedAt: string;
  endpoint: string;
}

export interface HealthResponse {
  status: string;
  configured: boolean;
  latestSeq: number;
  version: string;
}

export interface NextcloudBirthdayStatus {
  configured: boolean;
  synced: boolean;
  calendar: string;
  calendarLabel: string;
  eventUid: string;
  date: string | null;
  summary: string | null;
}

export interface JournalTaskSyncAction {
  summary: string;
  due?: string | null;
  action: string;
}

export interface JournalTaskSyncResult {
  status: string;
  journal_id: string;
  journal_title: string;
  scanned_checkboxes: number;
  created_in_nextcloud: number;
  linked_existing: number;
  completed_in_nextcloud: number;
  completed_in_anytype: number;
  completed_in_seshat: number;
  results: JournalTaskSyncAction[];
}

export interface NextcloudTaskItem {
  uid: string;
  href: string;
  summary: string;
  status: string;
  completed: boolean;
  dueDate: string | null;
  completedAt: string | null;
  linkedEntityId: string | null;
  linkedEntityTitle: string | null;
  linkedEntityIcon: string | null;
  inCurrentMonthJournal: boolean;
}

export interface JournalCheckboxSyncStatus {
  journalId: string;
  journalTitle: string;
  objectId: string;
  objectTitle: string;
  objectIcon: string;
  checked: boolean;
  dueDate: string | null;
  inNextcloud: boolean;
  nextcloudCompleted: boolean;
}

export interface NextcloudTasksOverview {
  configured: boolean;
  tasksCalendar: string;
  nextcloudTasksUrl: string | null;
  nextcloudCalendarUrl: string | null;
  tasks: NextcloudTaskItem[];
  journalCheckboxes: JournalCheckboxSyncStatus[];
}

export interface ToggleNextcloudTaskResult {
  ok: boolean;
  href: string;
  completed: boolean;
  checkedInSeshat: number;
}

export interface BatchToggleNextcloudTasksResult {
  ok: boolean;
  updated: number;
  failed: number;
  checkedInSeshat: number;
  results: ToggleNextcloudTaskResult[];
}

export interface RescheduleTaskEntry {
  href: string;
  dueDate: string | null;
}

export interface RescheduleTaskItemResult {
  href: string;
  dueDate: string | null;
  ok: boolean;
  error?: string | null;
}

export interface RescheduleNextcloudTasksResult {
  ok: boolean;
  updated: number;
  failed: number;
  results: RescheduleTaskItemResult[];
}

export interface AssistantStatus {
  configured: boolean;
  provider: string;
  model: string;
  sensitiveConfigured?: boolean;
  sensitiveProvider?: string;
  sensitiveModel?: string;
}

export interface AssistantChatMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AssistantChatRequest {
  messages: AssistantChatMessage[];
  locale?: string;
  activeEntityId?: string | null;
  activeEntityTitle?: string | null;
  includeSensitive?: boolean;
}

export interface AssistantActionLog {
  tool: string;
  summary: string;
  entityId?: string | null;
  entityTitle?: string | null;
  mutated: boolean;
}

export interface AssistantChatResponse {
  reply: string;
  model: string;
  actions: AssistantActionLog[];
  mutated: boolean;
  sensitiveMode?: boolean;
}

export interface PublicAiSettings {
  provider: string;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  configured: boolean;
  source: string;
}

export interface PublicCaldavSettings {
  mode: string; // "nextcloud" | "custom"
  baseUrl: string;
  publicUrl: string;
  username: string;
  hasPassword: boolean;
  calendar: string;
  calendarLabel: string;
  tasksCalendar: string;
  eventsCalendarUrl: string;
  tasksCalendarUrl: string;
  webTasksUrl: string;
  webCalendarUrl: string;
  seshatPublicUrl: string;
  syncIntervalSecs: number;
  carddavAddressbook?: string;
  carddavUrl?: string;
  carddavSyncGroup?: string;
  configured: boolean;
  source: string;
}

export interface PublicImmichSettings {
  baseUrl: string;
  publicUrl: string;
  hasApiKey: boolean;
  configured: boolean;
  source: string;
}

export interface WorkspaceModelSettings {
  journalTypeId: string;
  communicationTypeId: string;
  contactTypeIds: string[];
  journalTabTypeIds: string[];
}

export interface UpdateWorkspaceModelSettingsInput {
  journalTypeId?: string;
  communicationTypeId?: string;
  contactTypeIds?: string[];
  journalTabTypeIds?: string[];
}

export interface PublicTranscriptionSettings {
  whisperUrl: string;
  whisperModel: string;
  hasWhisperApiKey: boolean;
  language: string;
  allowCloudFallback: boolean;
  configured: boolean;
  source: string;
}

export interface PublicImapSettings {
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  folder: string;
  processedFolder: string;
  markAsRead: boolean;
  maxPerSync: number;
  configured: boolean;
  source: string;
}

export interface PublicWeatherSettings {
  enabled: boolean;
  locationName: string;
  latitude: number | null;
  longitude: number | null;
  writeJournalFacts: boolean;
  enableRadvor: boolean;
  configured: boolean;
  source: string;
}

export interface PublicServerSettings {
  ai: PublicAiSettings;
  sensitiveAi: PublicAiSettings;
  caldav: PublicCaldavSettings;
  immich?: PublicImmichSettings;
  workspaceModel?: WorkspaceModelSettings;
  savedViews?: SavedTypeView[];
  transcription?: PublicTranscriptionSettings;
  imap?: PublicImapSettings;
  weather?: PublicWeatherSettings;
}

export interface UpdateAiSettingsPayload {
  provider?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  baseUrl?: string;
}

export interface UpdateServerSettingsInput {
  ai?: UpdateAiSettingsPayload;
  sensitiveAi?: UpdateAiSettingsPayload;
  caldav?: {
    mode?: string;
    baseUrl?: string;
    publicUrl?: string;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    calendar?: string;
    calendarLabel?: string;
    tasksCalendar?: string;
    eventsCalendarUrl?: string;
    tasksCalendarUrl?: string;
    webTasksUrl?: string;
    webCalendarUrl?: string;
    seshatPublicUrl?: string;
    syncIntervalSecs?: number;
    carddavAddressbook?: string;
    carddavUrl?: string;
    carddavSyncGroup?: string;
  };
  immich?: {
    baseUrl?: string;
    publicUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  };
  workspaceModel?: UpdateWorkspaceModelSettingsInput;
  savedViews?: SavedTypeView[];
  transcription?: {
    whisperUrl?: string;
    whisperModel?: string;
    whisperApiKey?: string;
    clearWhisperApiKey?: boolean;
    language?: string;
    allowCloudFallback?: boolean;
  };
  imap?: {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    folder?: string;
    processedFolder?: string;
    markAsRead?: boolean;
    maxPerSync?: number;
  };
  weather?: {
    enabled?: boolean;
    locationName?: string;
    latitude?: number;
    longitude?: number;
    clearLocation?: boolean;
    writeJournalFacts?: boolean;
    enableRadvor?: boolean;
  };
}

export interface WeatherHourPoint {
  time: string;
  temp: number | null;
  precip: number | null;
  precipProb: number | null;
  cloudCover: number | null;
  windSpeed: number | null;
  windGust: number | null;
  windDir: number | null;
  weatherCode: number | null;
  uvIndex: number | null;
  source: string;
}

export interface WeatherDaySummary {
  targetDate: string;
  model: string;
  tempMin: number | null;
  tempMax: number | null;
  precipSum: number | null;
  precipProbMax: number | null;
  windMax: number | null;
  gustMax: number | null;
  uvMax: number | null;
  weatherCode: number | null;
  windSeverity: number;
  hours: WeatherHourPoint[];
}

export interface WeatherSnapshotRecord {
  targetDate: string;
  forecastDate: string;
  leadDays: number;
  capturedAt: string;
  model: string;
  tempMin: number | null;
  tempMax: number | null;
  precipSum: number | null;
  precipProbMax: number | null;
  windMax: number | null;
  gustMax: number | null;
  uvMax: number | null;
  weatherCode: number | null;
  hours: WeatherHourPoint[];
}

export interface WeatherActualRecord {
  targetDate: string;
  fetchedAt: string;
  stationName: string | null;
  tempMin: number | null;
  tempMax: number | null;
  tempAvg: number | null;
  precipSum: number | null;
  windMax: number | null;
  cloudAvg: number | null;
  weatherCode: number | null;
  hours: WeatherHourPoint[];
  journalFactsWrittenAt: string | null;
}

export interface WeatherComparisonItem {
  leadDays: number;
  forecastDate: string;
  model: string;
  forecastTempMin: number | null;
  forecastTempMax: number | null;
  forecastPrecipSum: number | null;
  forecastWeatherCode: number | null;
  deltaTempMin: number | null;
  deltaTempMax: number | null;
  deltaPrecipMm: number | null;
  rainPredicted: boolean;
  rainActual: boolean;
  rainHit: boolean;
}

export interface RadvorStep {
  timestamp: string;
  precipMm: number;
  precipRateMmh: number;
  precipMax15kmMmh: number;
  coverage15km: number;
  nearestDistKm: number | null;
  nearestCardinal: string | null;
}

export interface RainAlertInfo {
  status: "raining" | "upcoming" | "dry";
  source: "radvor" | "minutely15" | "forecast" | "none";
  headlineDe: string;
  headlineEn: string;
  detailDe: string;
  detailEn: string;
  startsInMinutes: number | null;
  endsInMinutes: number | null;
  nearestDistKm: number | null;
  nearestCardinal: string | null;
  steps: RadvorStep[];
}

export interface WeatherDayResponse {
  configured: boolean;
  enabled: boolean;
  locationName: string;
  stationName: string | null;
  date: string;
  dayKind: "past" | "today" | "future";
  writeJournalFacts: boolean;
  liveForecast: WeatherDaySummary | null;
  rainAlert: RainAlertInfo | null;
  snapshots: WeatherSnapshotRecord[];
  actual: WeatherActualRecord | null;
  comparisons: WeatherComparisonItem[];
  error: string | null;
}

export interface WeatherLeadAccuracy {
  leadDays: number;
  sampleCount: number;
  maeTempMax: number | null;
  maeTempMin: number | null;
  biasTempMax: number | null;
  maePrecipMm: number | null;
  rainHits: number;
  rainTotal: number;
  rainAccuracyPct: number | null;
}

export interface WeatherAccuracyDayRow {
  targetDate: string;
  actualTempMin: number | null;
  actualTempMax: number | null;
  actualPrecipSum: number | null;
  actualWeatherCode: number | null;
  lead1TempMax: number | null;
  lead1PrecipSum: number | null;
  lead1DeltaMax: number | null;
  lead1RainHit: boolean | null;
  lead3TempMax: number | null;
  lead3PrecipSum: number | null;
  lead3DeltaMax: number | null;
  lead3RainHit: boolean | null;
}

export interface WeatherAccuracyResponse {
  days: number;
  locationName: string;
  totalActualDays: number;
  byLead: WeatherLeadAccuracy[];
  recentDays: WeatherAccuracyDayRow[];
}

export interface GeocodeResultItem {
  name: string;
  latitude: number;
  longitude: number;
  country: string;
  region: string;
}

export interface WeatherSyncSummary {
  snapshotsSaved: number;
  actualsSaved: number;
  journalFactsWritten: number;
  stationName: string | null;
  message: string;
}

export interface EmailMatchedContact {
  id: string;
  title: string;
  icon: string;
}

export interface EmailAttachmentPreview {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EmailImportPreview {
  filename: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  to: string;
  date: string;
  time: string;
  messageId: string;
  snippet: string;
  alreadyImported: boolean;
  matchedContact: EmailMatchedContact | null;
  attachments: EmailAttachmentPreview[];
}

export interface ImportEmailRequest {
  filename: string;
  dataBase64: string;
  contactEntityId?: string | null;
  communicationTypeId?: string | null;
  direction?: string | null;
  includeAttachments?: boolean;
  markSensitive?: boolean;
}

export interface EmailImportResult {
  entityId: string;
  title: string;
  skippedDuplicate: boolean;
  attachmentsImported: number;
  matchedContactId: string | null;
}

export interface ImapSyncResult {
  folder: string;
  scanned: number;
  imported: number;
  skippedDuplicates: number;
  errors: string[];
  createdEntityIds: string[];
}

export interface ImmichPhotoItem {
  id: string;
  originalFileName: string;
  mediaType: string;
  takenAt: string;
  localTime: string | null;
  city: string | null;
  country: string | null;
  description: string | null;
  width: number | null;
  height: number | null;
  duration: string | null;
  webUrl: string;
}

export interface ImmichDayPhotosResponse {
  configured: boolean;
  dayKey: string;
  publicUrl: string;
  photos: ImmichPhotoItem[];
}

export interface ImmichAssetDataResponse {
  assetId: string;
  mimeType: string;
  dataBase64: string;
}

export interface CarddavContactSummary {
  uid: string;
  href: string;
  fullName: string;
  birthday: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  organization: string | null;
  categories: string[];
  note: string | null;
  linkedEntityId: string | null;
  linkedEntityTitle: string | null;
}

export interface EntityContactFields {
  title: string;
  carddavUid: string | null;
  birthday: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  organization: string | null;
  isCompany?: boolean;
}

export interface EntityCarddavStatus {
  configured: boolean;
  addressbook: string;
  linked: boolean;
  contact: CarddavContactSummary | null;
  suggestedMatches: CarddavContactSummary[];
  localFields: EntityContactFields;
  hasDiff: boolean;
}

export interface SyncEntityContactRequest {
  mode?: "pull" | "push" | "both";
  contactUid?: string | null;
  contactHref?: string | null;
  createInCarddav?: boolean;
}

export interface SyncEntityContactResult {
  ok: boolean;
  action: string;
  updatedFacts: number;
  pushedToCarddav: boolean;
  status: EntityCarddavStatus;
}

export interface BulkSyncContactsRequest {
  scope?: "linked_only" | "category" | "with_birthday" | "all";
  category?: string | null;
  contactUids?: string[];
  markSensitive?: boolean;
}

export interface BulkSyncContactsResult {
  ok: boolean;
  totalContactsInAddressbook: number;
  matchedContacts: number;
  createdPersons: number;
  updatedPersons: number;
  updatedFacts: number;
  unchanged: number;
  categoriesFound: string[];
}

export interface IntegrationTestResult {
  ok: boolean;
  message: string;
}

export interface AiModelOption {
  id: string;
  label: string;
}

export interface AnytypeTypeSummary {
  anytypeId: string;
  name: string;
  icon: string;
  objectCount: number;
  alreadyImportedCount: number;
  propertyNames: string[];
  isSystemType: boolean;
  mediaCount: number;
  mediaBytes: number;
}

export interface AnytypePreview {
  sourcePath: string;
  totalObjects: number;
  totalFiles: number;
  totalMediaBytes: number;
  oversizedFiles: number;
  types: AnytypeTypeSummary[];
}

export interface AnytypeImportInput {
  path: string;
  selectedTypeIds: string[];
  includeMedia: boolean;
  skipExisting?: boolean;
}

export interface AnytypeImportResult {
  typesCreated: number;
  typesReused: number;
  predicatesCreated: number;
  predicatesReused: number;
  entitiesCreated: number;
  entitiesSkipped: number;
  factsCreated: number;
  attachmentsCreated: number;
  attachmentsSkipped: number;
  warnings: string[];
}

export interface ObsidianTypeBucket {
  name: string;
  count: number;
}

export interface ObsidianPreview {
  sourcePath: string;
  markdownCount: number;
  alreadyImportedCount: number;
  mediaCount: number;
  mediaBytes: number;
  detectedTypes: ObsidianTypeBucket[];
  detectedProperties: string[];
  wikiLinkCount: number;
}

export interface ObsidianImportInput {
  path: string;
  defaultTypeName?: string;
  useFoldersAsTypes: boolean;
  useTagsAsTypes: boolean;
  importFrontmatterFacts: boolean;
  includeMedia: boolean;
  skipExisting: boolean;
}

export interface ObsidianImportResult {
  typesCreated: number;
  typesReused: number;
  predicatesCreated: number;
  predicatesReused: number;
  entitiesCreated: number;
  entitiesSkipped: number;
  factsCreated: number;
  attachmentsCreated: number;
  attachmentsSkipped: number;
  linksResolved: number;
  warnings: string[];
}

export interface BankTransactionPreview {
  bookingDate: string;
  valueDate: string | null;
  amount: number;
  currency: string;
  counterparty: string;
  counterpartyIban: string | null;
  purpose: string;
  bookingType: string | null;
  category: string | null;
  balanceAfter: number | null;
  alreadyImported: boolean;
  fingerprint: string;
}

export interface BankImportPreview {
  filename: string;
  detectedFormat: string;
  detectedBankLabel: string;
  accountName: string | null;
  accountIban: string | null;
  latestBalance: number | null;
  latestBalanceDate: string | null;
  totalCount: number;
  newCount: number;
  duplicateCount: number;
  dateFrom: string | null;
  dateTo: string | null;
  incomeSum: number;
  expenseSum: number;
  sample: BankTransactionPreview[];
  warnings: string[];
}

export interface BankImportInput {
  filename: string;
  dataBase64: string;
  accountNameOverride?: string | null;
  accountIbanOverride?: string | null;
  markSensitive: boolean;
  autoCategorize: boolean;
  skipExisting: boolean;
  updateAccountBalance: boolean;
}

export interface BankImportResult {
  detectedFormat: string;
  detectedBankLabel: string;
  accountEntityId: string | null;
  accountEntityTitle: string | null;
  transactionsCreated: number;
  transactionsSkipped: number;
  balanceRecorded: boolean;
  warnings: string[];
}

export interface ZipExportResult {
  path: string;
  sizeBytes: number;
  entityCount: number;
  archivedEntityCount: number;
  factCount: number;
  attachmentCount: number;
  attachmentBytes: number;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  status: "update_available" | "up_to_date" | "no_published_release";
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  releaseUrl: string;
  downloadUrl: string | null;
  downloadFilename: string | null;
  canAutoInstall: boolean;
  autoInstallNote: string | null;
  platform: string;
}

export interface UpdateProgressEvent {
  phase: "checking" | "downloading" | "installing" | "restarting";
  downloaded: number;
  total: number | null;
}

export interface JournalNoteEntry {
  entityId: string;
  title: string;
  icon: string;
  dayKey: string;
  scope: "daily" | "monthly" | "yearly";
  docJson: Record<string, unknown>;
  attachmentCount: number;
  updatedAt: string;
}

export interface DayEntityPropChip {
  predicateId: string;
  title: string;
  icon: string;
  displayValue: string;
  entityRefId: string | null;
}

export interface DayRelatedEntity {
  entityId: string;
  title: string;
  icon: string;
  color: string | null;
  typeIds: string[];
  matchedDate: string;
  matchedPredicateTitle: string | null;
  snippet: string;
  updatedAt: string;
  properties: DayEntityPropChip[];
}

export interface WhatsappDayPreview {
  date: string;
  messageCount: number;
  mediaCount: number;
  alreadyImported: boolean;
  sample: string;
}

export interface WhatsappMatchedContact {
  id: string;
  title: string;
  icon: string;
}

export interface WhatsappImportPreview {
  filename: string;
  chatName: string;
  senders: string[];
  totalMessages: number;
  totalDays: number;
  mediaFilesInArchive: number;
  firstDate: string | null;
  lastDate: string | null;
  matchedContact: WhatsappMatchedContact | null;
  days: WhatsappDayPreview[];
}

export interface ImportWhatsappRequest {
  filename: string;
  dataBase64: string;
  chatNameOverride?: string | null;
  contactEntityId?: string | null;
  communicationTypeId?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  includeMedia: boolean;
  markSensitive: boolean;
}

export interface WhatsappImportResult {
  chatName: string;
  communicationTypeId: string;
  daysCreated: number;
  daysUpdated: number;
  messagesImported: number;
  messagesSkipped: number;
  attachmentsImported: number;
  createdEntityIds: string[];
}

export interface ClipPageRequest {
  url: string;
  title?: string | null;
  author?: string | null;
  siteName?: string | null;
  excerpt?: string | null;
  contentHtml?: string | null;
  contentText?: string | null;
  typeName?: string | null;
  imageUrls?: string[];
  downloadImages?: boolean;
}

export interface ClipPageResponse {
  entityId: string;
  title: string;
  typeName: string;
  url: string;
  updated: boolean;
  attachmentsCreated: number;
  blockCount: number;
  warnings: string[];
  appendedTurns?: number;
  unchanged?: boolean;
}

export interface TranslateTextRequest {
  text: string;
  sourceLang?: string;
  targetLang: string;
  entityId?: string;
  contextHint?: string;
}

export interface TranslateTextResponse {
  translatedText: string;
  targetLang: string;
  sourceLang?: string | null;
  provider: string;
  model: string;
  sensitiveMode: boolean;
}
