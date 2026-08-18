export interface JournalEntry {
  id: string;
  userId: string;
  tradeId: string | null;
  title: string;
  body: string;
  tags: string[];
  screenshotUrls: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateJournalEntryInput {
  tradeId?: string;
  title: string;
  body: string;
  tags?: string[];
}

export type UpdateJournalEntryInput = Partial<
  Omit<CreateJournalEntryInput, "tradeId">
>;

/** Returned by POST /journal/screenshots/presign so the web app can PUT
 * the file directly to object storage without routing bytes through core. */
export interface PresignedUpload {
  uploadUrl: string;
  fileUrl: string;
  expiresAt: string;
}
