// The standard traits (spec/traits.md), typed for libraries only: the receiver accepts any value, and a key
// that is not a field here is the application's own (the index signature). Each trait has a privacy class
// there; `age` counts years, `birthday` is a date as `1994-01-24`, `createdAt` an RFC 3339 instant.

/** A postal address. */
export interface Address {
  city?: string | undefined;
  country?: string | undefined;
  postalCode?: string | undefined;
  state?: string | undefined;
  street?: string | undefined;
}

/** A company or another organization. `id` is a string; a number is accepted on the wire. */
export interface Organization {
  name?: string | undefined;
  id?: string | undefined;
  industry?: string | undefined;
  /** spelled `employeeCount`, unlike Segment's `employee_count`. */
  employeeCount?: number | undefined;
  plan?: string | undefined;
}

/** The standard `traits` of an `identify` call, plus the application's own. */
export type UserTraits = {
  address?: Address | undefined;
  age?: number | undefined;
  avatar?: string | undefined;
  birthday?: string | undefined;
  company?: Organization | undefined;
  createdAt?: string | undefined;
  description?: string | undefined;
  email?: string | undefined;
  firstName?: string | undefined;
  gender?: string | undefined;
  /** The same value as `userId`. */
  id?: string | undefined;
  lastName?: string | undefined;
  name?: string | undefined;
  phone?: string | undefined;
  title?: string | undefined;
  username?: string | undefined;
  website?: string | undefined;
} & Record<string, unknown>;

/** The standard `traits` of a `group` call, plus the application's own. */
export type GroupTraits = {
  address?: Address | undefined;
  avatar?: string | undefined;
  createdAt?: string | undefined;
  description?: string | undefined;
  email?: string | undefined;
  employees?: number | undefined;
  /** The same value as `groupId`. */
  id?: string | undefined;
  industry?: string | undefined;
  name?: string | undefined;
  phone?: string | undefined;
  plan?: string | undefined;
  website?: string | undefined;
} & Record<string, unknown>;
