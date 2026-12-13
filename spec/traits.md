# OAE standard traits

The standard traits are the keys of `traits` that OAE names and types so that a library can offer them typed: [UserTraits](#user-traits) in an `identify` call and [GroupTraits](#group-traits) in a `group` call. They are part of the [model](model.md), typed in the generated code only:

- The receiver accepts any value for any trait, and any other key of `traits` stays allowed and passes through untouched (`M-object-fields`). Nothing here adds a reason to reject a message.
- A library does not check a standard trait. A typed trait is a convenience for the application, not a constraint.
- Commerce objects and events are not traits and come in a later plan.

The keys are those that Segment reserves for the same two calls, so that an application that migrates keeps its trait names. They were checked against Segment's documentation on 2026-12-11. The types, the wording and the privacy classes are ours; no text is copied.

## Privacy classes

A class says what kind of personal data a trait is, so that a library, a receiver or a sink can filter by it. The classes are ours and cover every standard trait.

| Class | Meaning | Example |
|---|---|---|
| identifier | Names a person, or reaches one: an account, an address, a number | `email`, `phone`, `address` |
| personal | Describes a person: who they are, what they do, when they were born | `age`, `firstName`, `company` |
| organizational | Describes a company or another group; personal data only together with a person | `industry`, `plan`, `employees` |

`id` is an identifier although it duplicates `userId` or `groupId`: it is listed because Segment reserves it, and a library does not fill it in.

## Shared types

Two nested types are used by both trait sets. A nested type is sent as a JSON object, and each of its keys is optional.

| Type | Keys | Kind |
|---|---|---|
| Address | `city`, `country`, `postalCode`, `state`, `street` | strings; a postal address |
| Organization | `name`, `id`, `industry`, `employeeCount`, `plan` | `id`: string (a number is accepted on the wire); `employeeCount`: integer; the others strings |

Segment writes `employee_count` with an underscore. OAE spells it `employeeCount`, like every other key of the format.

## User traits

The standard keys of `traits` in an `identify` call.

| Trait | Type | Class | Meaning |
|---|---|---|---|
| `address` | Address | identifier | Where the person lives or receives mail |
| `age` | integer | personal | The person's age in years at the time of the call |
| `avatar` | string | personal | Address of a picture of the person |
| `birthday` | string | personal | The person's date of birth, as `1994-01-24` |
| `company` | Organization | personal | The company the person works for |
| `createdAt` | string | personal | When the person's account was created, as an RFC 3339 instant |
| `description` | string | personal | A free-text description the person gives about themselves |
| `email` | string | identifier | The person's email address |
| `firstName` | string | identifier | The person's given name |
| `gender` | string | personal | The person's gender, as the application records it |
| `id` | string | identifier | The person's id in the application; the same value as `userId` |
| `lastName` | string | identifier | The person's family name |
| `name` | string | identifier | The person's full name |
| `phone` | string | identifier | The person's phone number |
| `title` | string | personal | The person's position, usually at a company |
| `username` | string | identifier | The person's handle, unique in the application |
| `website` | string | identifier | The person's own address on the web |

## Group traits

The standard keys of `traits` in a `group` call. A group is a company, a team, an account or any other set of users.

| Trait | Type | Class | Meaning |
|---|---|---|---|
| `address` | Address | organizational | Where the group is located or receives mail |
| `avatar` | string | organizational | Address of a picture of the group |
| `createdAt` | string | organizational | When the group was created, as an RFC 3339 instant |
| `description` | string | organizational | A free-text description of the group |
| `email` | string | organizational | The group's email address |
| `employees` | integer | organizational | The group's number of employees |
| `id` | string | organizational | The group's id in the application; the same value as `groupId` |
| `industry` | string | organizational | The industry the group is part of |
| `name` | string | organizational | The group's name |
| `phone` | string | organizational | The group's phone number |
| `plan` | string | organizational | The plan the group is subscribed to |
| `website` | string | organizational | The group's address on the web |

Segment documents `employees` with the type string; a number is what its libraries send, so OAE types it as an integer.

## Custom traits

Any key of `traits` that is not standard is the application's own. It passes through with its value, whatever the type. In the generated code the standard traits are fields and the custom ones a map next to them.
