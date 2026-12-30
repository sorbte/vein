## Abstract

This paper introduces intent-aware authorization for Zero Trust CI/CD systems. Identity establishes who is making the request, but additional signals are required to decide whether access should be granted. We describe a control loop architecture where policy engines such as OPA and Cedar evaluate runtime context, justification, and human approvals before issuing access credentials. The system builds on SPIFFE-based workload identity and credential brokers, and enables fine-grained, auditable authorization. This is the third paper in a series on Zero Trust CI/CD design patterns.

## 2 What is Intent-Aware Authorization?

In traditional IAM systems, access control decisions are based on predefined role or group mappings. These models—RBAC (Role-Based Access Control) and ABAC (Attribute-Based Access Control)—assume that access privileges can be assigned ahead of time, regardless of when or why access is being requested. In Zero Trust CI/CD, this assumption no longer holds.

Intent-aware authorization adds a critical missing dimension: why access is being requested. It treats access as a contextual decision that must account for human approvals, workload metadata, SLA conditions, deployment type, and business justification.

For example, two CI jobs might share the same SPIFFE identity, but only one may have a recorded approval for production deployment. Similarly, emergency patches may require elevated access with a time-bound override token issued by an incident manager.

Why Static IAM Falls Short

Static IAM policies do not consider:

• 

Justification context : Why is access needed? Is it tied to an approved change ticket?

• 

Temporal constraints : Is this deployment occurring during an allowed window?

• 

SLA-driven gating : Does the job relate to a failed availability check?

• 

Human-in-the-loop approvals : Is there an active approval from an SRE or release manager?

Intent-aware authorization brings these dimensions into the policy decision point.

CI/CD Example: Production Deployment Approval

A real-world scenario:

• 

CI job: spiffe://ci/org/release 

• 

Action: Push container to production

• 

Context:

– 

Git commit approved and merged

– 

PagerDuty override token attached

– 

SLA breach recorded on affected service

• 

Policy: Allow only if all three conditions are true

This style of policy evaluation cannot be encoded in IAM roles or predefined group-based access models. It requires runtime signals and intent awareness at the point of access.

Relation to ABAC: From Attributes to Intent

ABAC systems traditionally decide access based on a set of attributes about the subject, resource, action, and environment. While this model is flexible, most real-world ABAC implementations use static tags—such as environment = “prod” or team = “billing”—to make decisions. This misses the dynamic nature of CI/CD workflows.

Intent-aware authorization extends ABAC by introducing runtime signals and justification tokens as first-class attributes. For example:

• 

input.justification.approval = "change_12345" 

• 

input.deployment.window = "offpeak" 

• 

input.sla_breach = true 

These attributes are ephemeral, externally validated, and tied to the specific execution context—not hardcoded into the identity or environment.

Rather than replacing ABAC, intent-aware systems build on its foundations, adding dynamic attributes, temporal logic, and external state evaluation. This evolution supports precise, policy-driven access in CI/CD pipelines where context and justification matter more than static roles or tags.

## 3 Control Loops in Authorization

Traditional access control models treat authorization as a one-time gate: a request arrives, a policy is evaluated, and access is either granted or denied. In Zero Trust CI/CD systems, this binary, stateless decision is insufficient.

Intent-aware authorization models access as a continuous control loop , where each access decision is influenced by identity, justification, runtime context, and feedback signals. This loop supports revocation, dynamic approval, and real-time policy enforcement—particularly important in CI/CD environments where jobs are ephemeral and operational conditions change rapidly.

Authorization as a Runtime Control Loop: 

[SPIFFE Identity]
↓
[Policy Evaluation Engine]
↓
[Credential Broker / Issuer]
↓
[Access Token or Secret]
↓
[Target System Access (e.g., Cloud, DB)]
↓
[Telemetry + Runtime Signals (SLA, Audit)]
↓
[Back into Policy Evaluation]

This structure formalizes intent-aware enforcement as a feedback-driven system. Each access request is evaluated based on real-time conditions, and access may be revoked or denied in subsequent iterations if policy violations or environmental changes are detected.

Contrasting Static and Loop-Based Authorization

In traditional IAM models (RBAC/ABAC), access is granted through predefined mappings:

[Job Identity] → [IAM Role] → [Static Access Grant]

In intent-aware systems, access is granted only after dynamic, real-time evaluation:

[Job Identity + Context] → [Dynamic Policy Evaluation] → [Just-in-Time Access]

This distinction is crucial in Zero Trust CI/CD: jobs are short-lived, policies must reflect current state, and context must evolve across pipeline stages.

Examples of Loop Triggers

Intent-aware control loops respond to signals such as:

• 

Expiration of an incident override token

• 

Approval withdrawn on a change ticket

• 

SLA status changing from ”critical” to ”stable”

• 

Time-of-day restrictions or maintenance windows

• 

Security alert on the source environment

Each of these can trigger re-evaluation, denial of further access, or revocation of previously granted credentials.

Rego (OPA) Example

⬇ 

package authz 

default allow = false 

allow {

input . spiffe_id == ” spiffe :// ci / org / deploy - job ”

input . action == ” push ”

input . resource == ” s3 :// prod - release - artifacts ”

input . justification . status == ” approved ”

within_maintenance_window ( input . time )

}

within_maintenance_window ( time ) {

time >= ”02:00”

time <= ”05:00”

}

Sample Input (runtime context): 

⬇ 

{

” spiffe_id ”: ” spiffe :// ci / org / deploy - job ”,

” action ”: ” push ”,

” resource ”: ” s3 :// prod - release - artifacts ”,

” justification ”: { ” status ”: ” approved ” },

” time ”: ”02:15”

}

Cedar Policy Example

⬇ 

permit (

principal == workload ::” spiffe :// ci / org / deploy - job ”,

action == action ::” publish ”,

resource == artifact ::” prod - artifact ”

)

when {

context . justification == ” approved_change_ticket ” &&

context . override == false &&

context . timestamp >= ”2025-04-20 T02 :00:00 Z ” &&

context . timestamp <= ”2025-04-20 T05 :00:00 Z ”

};

Python Broker Simulation (Control Loop)

⬇ 

def evaluate_access ( input_data ):

if input_data [” spiffe_id ”] != ” spiffe :// ci / org / deploy - job ”:

return False 

if input_data [” justification ”][” status ”] != ” approved ”:

return False 

return is_within_window ( input_data [” time ”])

[节选到此，后续正文见来源 URL]

## 4 Revocation and Time-Bound Access

Access in Zero Trust CI/CD must be revocable—not just based on token expiration but based on runtime policy evaluation. Unlike traditional systems where access is granted once and assumed valid for its duration, intent-aware brokers must continuously re-evaluate whether access is still justified.

The Challenge with JWTs and Certificates

JWTs (such as SPIFFE JWT-SVIDs) are designed for self-contained identity, but do not support revocation natively. Once issued, they remain valid until expiry. To mitigate this:

• 

Brokers must issue JWTs with short TTLs (e.g., 5–15 minutes).

• 

Brokers must refuse to reissue new tokens when justification changes.

Certificates (X.509-SVIDs) can technically be revoked using CRLs or OCSP, but these mechanisms are operationally complex and not suitable for short-lived CI workloads. Instead, we favor revocation-by-denial: stop issuing new tokens if policy checks fail.

Intent-Aware Lease Pattern: 

[Policy Passed] → [Token Issued for 15 min]
↓
[Revoked Justification or SLA Trigger]
↓
[Broker Refuses Renewal / Next Issuance]

Broker Simulation in Python

⬇ 

def evaluate_access ( request ):

if request [” justification ”] != ” approved ”:

return None 

if not is_within_window ( request [” timestamp ”]):

return None 

return issue_token ( request [” spiffe_id ”])

def is_within_window ( ts ):

return ”02:00” <= ts <= ”05:00”

Key point: revocation is enforced not by invalidating tokens mid-use, but by refusing further issuance when runtime signals change.

Credential Issuance Example: AWS STS with SPIFFE Identity

A frequent implementation is a broker issuing short-lived AWS credentials using a SPIFFE JWT-SVID and the AssumeRoleWithWebIdentity API. This allows SPIFFE identities to interoperate with cloud-native identity systems in a secure, revocable way.

Broker Flow: 

[CI Job] → [SPIRE issues JWT-SVID]
→ [Broker evaluates policy: justification + time]
→ [Broker calls AWS STS AssumeRoleWithWebIdentity]
→ [Job receives 15-min credentials]

Python Example: 

⬇ 

import boto3 

def assume_aws_role ( jwt_token ):

sts = boto3 . client (’ sts ’)

creds = sts . assume_role_with_web_identity (

RoleArn =” arn : aws : iam ::123456789012: role / CIProdDeployRole ”,

RoleSessionName =” ci - session ”,

WebIdentityToken = jwt_token ,

DurationSeconds =900

)

return creds [’ Credentials ’]

Security Characteristics: 

• 

Token lifetime is tightly bounded (15 minutes).

• 

No static secrets or permanent role bindings.

• 

Future requests can be rejected based on live policy state.

Runtime Signals That Trigger Revocation

• 

SLA state changes from normal to critical 

• 

Human override is expired or withdrawn

• 

Change ticket marked rejected or rollback 

• 

Deployment window closes

By encoding these signals into broker logic or policy engines like OPA or Cedar, Zero Trust CI/CD environments maintain fine-grained control over workload access.

Summary

[节选到此，后续正文见来源 URL]

## 5 Justification Tokens and Human-in-the-Loop Access

While SPIFFE-based identity establishes who is making the request, it does not capture why . In high-assurance environments—particularly for production deployments, incident mitigation, or sensitive data access—authorization must include a layer of human intent and approval.

What is a Justification Token?

A justification token represents external authorization metadata that a policy engine can inspect. It could be:

• 

A signed approval object from a change management system

• 

A token issued by PagerDuty for an incident response

• 

A temporary override key generated via Slack, ServiceNow, or internal approval tools

These tokens are passed into the broker context and validated during policy evaluation.

Authorization Flow with Justification: 

[CI Job]
↓
[SPIFFE Identity] + [Justification Token]
↓
[Broker → Policy Engine (OPA/Cedar)]
↓
[Access Granted or Denied]

Cedar Example with Justification

⬇ 

permit (

principal == workload ::” spiffe :// ci / org / critical - deploy ”,

action == action ::” deploy ”,

resource == cluster ::” prod - east ”

)

when {

context . approval == ” change - req -2025-112” &&

context . token . valid == true &&

context . token . expires >= now ()

};

OPA Rego Example

⬇ 

package authz 

default allow = false 

allow {

input . spiffe_id == ” spiffe :// ci / org / deploy ”

input . approval . status == ” approved ”

input . token . expiry > time . now 

}

Broker Runtime Example (Python)

⬇ 

def check_approval ( input_data ):

token = input_data . get (” token ”, {})

if token . get (” status ”) != ” approved ”:

return False 

if token . get (” expiry ”) < datetime . utcnow ():

return False 

return True 

Human-in-the-Loop Use Cases

• 

Production Release Approval : CI jobs blocked until a release manager issues a signed token.

• 

Incident Patching : PagerDuty generates temporary override tokens during an outage window.

• 

Maintenance Windows : Dev teams submit maintenance plans that generate scoped tokens valid for a time period.

Design Considerations

• 

Tokens should be signed or stored in an auditable approval registry.

• 

Brokers must be able to query or verify tokens independently.

• 

The expiration or status of the token must influence real-time access decisions.

Summary

Justification tokens inject human intent into machine-time authorization. They serve as run-time-bound approval attestations, enabling safe override, emergency access, and sensitive deployment gating. In intent-aware CI/CD systems, they are essential for bridging operational workflows with policy engines.

Next, we explore full-stack architectural patterns that tie together identity, broker logic, and runtime policy enforcement.

## 10 Conclusion

Intent-aware authorization is the natural evolution of Zero Trust CI/CD. It moves beyond ”who are you?” into ”why do you need access, now, under what conditions?” This shift is essential in environments where pipelines are short-lived, access is sensitive, and risk is dynamic.

By combining:

• 

SPIFFE-based identity (verifiable, runtime-issued)

• 

Credential brokers (decoupling identity from access)

• 

Policy engines (OPA, Cedar) with context and justification

…we achieve secure, auditable, and revocable access at runtime.

Key Takeaways: 

• 

Access should be granted not just by role or tag, but based on declared intent.

• 

Authorization must be modeled as a runtime control loop with feedback.

• 

Human approvals, SLA triggers, and incident context must influence policy.

• 

Brokers become enforcement meshes—contextual, continuous, and verifiable.

This paper concludes a three-part series on Zero Trust CI/CD. While identity and access are foundational, we argue that intent is the missing dimension—where compliance, governance, and security meet operational velocity.

These patterns extend beyond CI/CD pipelines. They are equally relevant to any platform engineering environment that supports multi-tenant workloads, federated systems, or infrastructure-as-a-service platforms. Embedding intent into policy decisions enables scalable enforcement without central bottlenecks—key to building reliable and secure internal platforms at scale.

## Provenance

- Title: Intent-Aware Authorization for Zero Trust CI/CD
- Authors: Surya Teja Avirneni
- Publication date: 2025-04-21
- arXiv: 2504.14777v1
- URL: https://arxiv.org/abs/2504.14777v1
- License evidence: https://arxiv.org/html/2504.14777v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
