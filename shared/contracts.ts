export const demoActors = {
  east: { label: 'Alice · East', token: 'demo-east-77fc1a337d074c81b21fced1200c3b2d' },
  west: { label: 'Bob · West', token: 'demo-west-a7b307f8e3d54e23a494cf21bf3ac98e' },
} as const;

export const sortFields = ['learnerName', 'serialNumber', 'issuedDate'] as const;
export type SortField = (typeof sortFields)[number];
export type Course = { id: number; title: string };
export type LearnerIssuanceStatus = 'ELIGIBLE' | 'NOT_COMPLETED' | 'ALREADY_CERTIFIED' | 'CERTIFICATE_REVOKED';
export type CourseLearnerPage = {
  items: { enrollmentId: number; learnerName: string; completed: boolean; status: LearnerIssuanceStatus }[];
  total: number;
};
export type Certificate = {
  id: number;
  serialNumber: string;
  course: Course;
  learner: { id: number; name: string };
  status: 'ACTIVE' | 'REVOKED';
  issuedAtUtc: string;
  issuedLocalDate: string;
  issuedLocalDateTime: string;
  issuedTimeZone: string;
  revokedAtUtc: string | null;
};
export type CertificatePage = { items: Certificate[]; page: number; pageSize: number; total: number };
export type Actor = {
  email: string;
  role: 'TENANT_ADMIN';
  tenant: { id: number; name: string; timeZone: string };
};
export type IssueResult = {
  enrollmentId: number;
  learnerId: number;
  learnerName: string;
} & (
  | { outcome: 'issued'; certificateId: number }
  | { outcome: 'skipped'; reason: Exclude<LearnerIssuanceStatus, 'ELIGIBLE'> }
  | { outcome: 'failed'; reason: 'SERIAL_UNAVAILABLE' }
);
export type BulkResult = {
  operationId: number;
  courseId: number;
  summary: Record<IssueResult['outcome'], number>;
  results: IssueResult[];
};
