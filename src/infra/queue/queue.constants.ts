/** BullMQ queue names. */
export const QUEUES = {
  /** Push + email delivery of notifications (retried on failure). */
  notifications: 'notifications',
  /** Scheduled housekeeping: overdue loans, reminders, expiry, cleanup. */
  maintenance: 'maintenance',
} as const;
