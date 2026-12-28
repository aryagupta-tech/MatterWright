# MatterWright build review · 27 December 2026

MatterWright can generate and digitally check a limited set of USB devices. A checked design is ready for a person to review. There is no evidence here that a physical prototype works or that a product is fit for sale.

## Coverage against the build brief

| Area | Available today | Remaining work |
| --- | --- | --- |
| Intent and architectures | Text, voice, traceable requirements, clarification, bounded part and layout choices, cost and size comparisons. Offline mode reads English with rules. | Only the [supported USB designs](SUPPORT.md) are covered. Candidate ranking cannot confirm current supplier stock or a final delivered cost. |
| Hardware data and work queue | [Versioned IR](HARDWARE-IR.md), frozen parts, PostgreSQL queue, hash-addressed files, stage retries and reuse. Logical engineering roles run as code and workers. | No general-purpose engineering agent team or evidence of reliability under production load. |
| Catalog and sourcing | Source records, datasheet extraction, review states, dated price observations, substitution checks. | [Catalog verification](CATALOG.md) is automated. Engineers still have to check the assumptions against primary documents and physical samples. No live distributor feed. |
| Electronics, enclosure and firmware | KiCad sources, routing, fabrication files, STEP/STL, firmware source and UF2, compiled binary emulation and independent digital checks. | Generic board rules. No supplier-specific production sign-off, strength, thermal, EMC, lifetime or real device testing. |
| Studio and revisions | Creator and Engineer views, input languages, 3D assembly, checks, editable parameters, proposed changes and repair previews. | Changes use supported operations. Arbitrary CAD editing and firmware development require external tools. Language selection sets the input language. |
| Approvals and test lab | Package-bound human review, named operators, serial and firmware tracking, manual measurements that cannot be edited once saved, private photo attachments, synthetic lab data kept separate. | Qualification is verified outside the app. No authenticated instrument feeds. Manual readings and photos rely on the operator. The public studio has no accounts, so recording needs a named session through the API. |
| Manufacturing | Planning estimates, simulated workshop, manual supplier quotes for one approved prototype, order records and status changes. | No automated supplier submission, payments, shipping integrations or production release. |
| Collaboration and API | Private projects, duplication, member roles, module descriptions, scoped agent keys and revision checks. | No public marketplace or licensing transactions. The public studio opens a guest session and has no account login page. |
| Isolation and operations | Restricted engine containers, quotas, health checks, persisted builds, access checks, [deployment and backup instructions](DEPLOYMENT.md). | Worker isolation checks cover the configured containers. No independent security audit or disaster recovery certification. |

## What was tested

A clean export of the tracked sources started in an isolated Compose project with new volumes, no environment file and offline mode enabled. Cached Docker layers were available. No paid model calls were needed for the local checks. This exercise does not demonstrate a cold download of every dependency.

- Both TypeScript checks passed. All 148 automated tests passed in 30.3 seconds, including package changes, unqualified reviewers, synthetic readings, mixed serials, incorrect firmware, expired quotes and mock fulfillment. Test credentials and fixture readings stayed in disposable test databases.
- All [12 offline drills](../bench/results/offline-audit.json) passed in 93.2 seconds of measured drill time. The four-button controller passed 41 digital checks. Changing the corner radius reused ten steps and reran five. A 1.2 mm enclosure wall blocked release. The proposed 2 mm repair passed without changing requirements.
- An unconfirmed display stayed in draft. The CAD worker and API recovered from interruptions. Tests inspected the three running engines for non-root execution, network isolation, read-only roots and restricted mounts. Interruptions were confined to the local test stack.
- All 11 Chrome tests passed locally in 99 seconds and on AWS in 212 seconds. The suite exercises the interactive assembly, language selection, layout, both modes, a checked revision, a design edit, guest restrictions, an estimate, project privacy and mobile widths.

The [earlier request benchmark](../bench/results/requests.md) is historical. It includes a failure and was not rerun as part of this review. No held-out generalization result, human engineering approval, real hardware test, supplier quote or purchase is claimed.

After the full Chrome run, a further check at 320 pixels exposed horizontal overflow from the 3D controls. The controls now stack on narrow phones. All three affected browser tests passed again on the deployed site in 13.9 seconds. The menu, input selection and page width were also checked at 320, 375 and 1440 pixels.
