## Abstract

Job scheduling under various constraints to achieve global optimization is a well-studied problem. However, in scenarios that involve time-dependent constraints, such as scheduling backup jobs, achieving global optimization may not always be desirable. This paper presents a framework for scheduling new backup jobs in the presence of existing job schedules, focusing on satisfying intent-based constraints without disrupting current schedules. The proposed method accommodates various scheduling intents and constraints, and its effectiveness is validated through extensive testing against a variety of backup scenarios on real-world data from Veritas Netbackup customer policies.

## 2 User-intent for scheduling backup jobs

Scheduling jobs is a well-studied problem in computer science and operations research, often approached with methods that prioritize jobs based on some metric such as importance (e.g., priority scheduling), queued time (e.g., first-come-first-served), or expected duration (e.g., shortest-job-first). These approaches work well for optimizing the order of independent jobs but fall short in enterprise backup scheduling, where an initial queue of jobs is typically predefined, and new jobs must be integrated with minimal disruption to existing schedules. Global optimization techniques, such as genetic algorithms, simulated annealing, or integer programming, aim to optimize the schedule globally, but may lead to an undesirable reconfiguration of pre-existing schedules. Furthermore, backup administrators impose domain-specific constraints (outlined in § 3 ), such as maintaining affinity between related schedules or limiting overlaps between consecutive backups. These requirements demand specialized approaches that maximally preserve schedule integrity while adapting to dynamic workloads.

Figure 2: From the intent, a small language model extracts parameters for the scheduler, which in turn integrates with the existing job windows, to create a new schedule that is designed to match the user intent. 

In this paper, we propose an algorithm that translates the intent and constraints specified by the backup admin into a schedule that minimally disrupts existing jobs. For example, an administrator might specify: “ Backup asset VM16as_v1 four times per week with minimal overlap with other backup jobs, and no more than twice on any day. " or “ Backup VM16as_v1 during lull periods for normal jobs. " As in Fig. 2 , this intent is processed through a language model that extracts key scheduling parameters required for scheduling, such as the number of new jobs requested, time period over which they will be distributed, average intended overlap, etc. The scheduling algorithm then relates these parameters with the distribution of existing jobs to generate a new schedule that best aligns with the specified intent.

## 3 Problem set-up and constraints

Assume we have a topology with clients connected to a single backup server as in Fig. 1 L. Over a length of time, these clients are being backed up via jobs. Each job is assigned a time-window of length , centered at :

(1) 

within which the backup must be completed – an example is shown in Table 1 .

Job window 
Client 
Start Time 
End Time 

client 1 
M 13:00 
M 17:00 
M 15:00 
2.00 

W 15:00 
W 18:00 
W 16:30 
1.50 

client 2 
Su 23:00 
M 00:30 
Su 23:45 
0.75 

Table 1: Example schedules for 2 clients and 3 jobs. 

We want to schedule new non-overlapping windows for an incoming client subject to both implicit and explicit (user-defined) constraints. Implicit constraints may include hardware limitations (such as the server’s capacity to process a maximum number of concurrent jobs) or the periodic nature of all jobs within a week. Explicit, user-defined constraints can involve requirements like a minimum spacing between consecutive jobs for the same client or the need for affinity with existing schedules.

In this paper, we assume that the window width is fixed as for all only for simplicity of notation. However, the logic is adaptable to arbitary .

3.1 Implicit constraints

1. 

Concurrency limit : Let be the number of existing jobs ( ) at time and be the maximum number of concurrent jobs the backup server can process. Then,

(2) 

2. 

Disjointedness : Unless backup jobs have long durations, the new backup windows must be mutually disjoint, meaning that , , and so on. Alternately,

(3) 

3. 

Periodicity : Enterprise backup schedules are usually
periodic in time, that is:

(4) 

This requirement closes the circle on ( 3 ) as .

3.2 Explicit constraints

1. 

Min spacing: The backup admin may adjust the spacing in ( 3 ) to:

(5) 

This may be necessary to minimize cloud costs from performing backups, write costs into storage, and the user’s recovery point objective requirements.

2. 

No. of windows: The admin selects , the number of backup windows required for the new client. Generally, increasing
adds more constraints to the scheduling problem. To ensure the problem is well-defined without violating ( 5 ), we require

(6) 

3. 

Expected overlap : The admin may choose an expected overlap with existing windows. For instance, if , the algorithm will attempt to schedule new jobs highly correlated with the time windows of existing jobs. Conversely, when , the new jobs will be staggered relative to the existing schedule. Also, this might be useful when the existing schedules are not for backups but for other high-priority jobs which must not be affected.

4. 

Self-affinity : The admin may want to reinforce an affinity towards or away from newly scheduled windows with a parameter . This parameter may help in breaking ties when several windows are equally likely to be suggested.

In the intent example above (reproduced here): “ Backup asset VM16as_v1 four times per week with minimal overlap with other backup jobs, and no more than twice on any day. ", hrs, hrs, , . We note that constraint in ( 6 ) is respected here as , and so this is a well-posed problem. However, whether is achievable depends on the existing schedules.

## 4 Scheduling algorithm

We begin by presenting the algorithm’s pseudo-code, followed by a detailed explanation of each step.

Algorithm 1 Pseudo-code for sampling algorithm 

Input: Existing schedules and intent parameters { , , , , }

Output: (set of scheduled time points)

Obtain the kernel density estimate based on ;

Use to create sampling distribution ;

Initialize an empty set of sampled times: ;

for to do 

    if then 

       terminate with error: ‘‘Unable to proceed’’;

   Sample from ;

   Update to account for ;

    ;

return ;

4.1 Construct the kernel density estimate 

The core idea of this algorithm is to identify high and low-density regions of existing jobs over time, enabling the determination of suitable regions for sampling. The kernel density estimate (KDE) provides an approximation of the underlying distribution from which were drawn. KDEs have been previously used in the literature for cloud-resource configuration [ 3 ] and for serving cost-effective LLMs [ 4 ] . Let be the KDE for with bandwidth . With an appropriate choice of , 1 1 
1 

For the bandwidth choice, one can use the Silverman’s rule of thumb [ 6 ] or Scott’s rule [ 5 ] . reveals the temporal density profile of existing jobs.

Figure 3: Sample with (solid blue) and without (dashed black) resolving edge effects and periodicity. The time axis is hours starting Mon 12:00 PM. 

One limitation of the bare obtained using a library like scipy.stats.gaussian_kde is the presence of edge-effects. While the true domain of is bounded within , the KDE inherently assumes an unbounded domain, extending over . This assumption introduces inaccuracies at the boundaries of and as the periodic nature of , as defined in ( 4 ), is not inherently captured. In other words, we need:

(7) 

The edge effects and periodicity constraints can be simultaneously addressed through a domain expansion approach – we expand the domain of from , where is comparable to , e.g., . The behavior of outside its original domain is augmented as a “wrap-around":

(8) 

The KDE of defined on the expanded domain is subsequently restricted to the interval and then normalized, to produce a PDF fully supported on and satisfying ( 7 ). In Fig. 3 , we show the raw and the resolved for a sample schedule.

4.2 Compute the sampling distribution 

Now, we want to construct a distribution that shows the following limiting behaviors:

• 

At , ,

• 

At , the minima of coincide with the maxima of .

We can achieve this schematically as:

(9) 

where we define is a function with an inverse density from that of . While there are multiple approaches to construct , in this paper, we adopt a straightforward choice: . As , by definition, it does not satisfy the non-negativity requirement of a valid probability density function (PDF); however, we can make by a shift:

(10) 

Figure 4: The original KDE and the distributions for various values of the overlap parameter . The time axis is hours starting Mon 12:00 PM. 

We can further normalize to convert this into a valid PDF – we will not do it here. As can be deduced from ( 10 ) or from Fig. 4 , the limiting conditions on at and are satisfied.

4.3 Sampling from and updating 

Given , our objective is to sample such that the scheduling constraints are satisfied. To achieve this, we adopt a greedy approach iteratively:

1. 

Identify with ties being broken randomly.

2. 

Update by excluding a -sized window around such that

(11) 

If the admin chooses an to replace by ( 5 ), update ( 11 ) with . If the self-affinity parameter , then in a collar region of width around , .

In Fig 5 , we show the sampling distribution (not a PDF) after two sampling rounds. Provided that the condition in ( 6 ) is not violated, at least for some , ensuring the completion of the process.

Figure 5: Example evolution of after two sampling rounds with and reinforcement . The time axis is hours starting Mon 12:00 PM.

## 5 Test results and summary

We utilized the massive corpus of backup schedules across hundreds of Veritas customers (PII redacted) over 26,142 clients (physical and virtual machines) between Sep 1 and Sep 26 2024, and and concluded the following:

• 

A significant 83% of backup jobs were configured using the default settings of NetBackup policies, highlighting the difficulty associated with manually aligning policy configurations with user intent.

• 

Approximately 3,400 backup jobs per week, across all Veritas Alta customers, failed with exit status 196 (backup window closed), indicating a considerable number of failures that could potentially be mitigated through more optimized scheduling strategies.

In Fig. 6 , we present the KDE for the existing backup job schedules on a single NetBackup primary server, over the course of a week. Incremental backup jobs were scheduled between 23:00-2:00 on Tuesdays and Saturdays, and full backup jobs were scheduled 23:00-5:00 on Sundays. On the left panel are the recommended backup times for the prompt “ Incremental backup for asset VM16as_v1 4 times with moderate overlap with my existing schedules. Ensure that they are spread apart by at least 10 hours ".

On the right panel is the output for the prompt “ I need to backup VM16as_v1 3 times but try to schedule them when no other backups are happening, and not more frequently than once every 40 hours. "

Figure 6: Left: Recommended schedule for new jobs with minimum spacing hrs and expected overlap . Right: Recommended schedule for new jobs with hrs and . The time axis is hours starting Mon 12:00 PM.

## 6 Conclusions

In this paper, we have proposed a novel framework for scheduling backup jobs in environments that require a careful balance between hardware constraints, minimizing disruptions to existing operations, and aligning with user-defined intents. We highlighted the differences between traditional constrained optimization problems and the specific challenges posed by backup job scheduling. From existing job schedules and by parsing the user intent as parameters, we carefully constructed a distribution from which to iteratively sample future backup windows, so as to not disrupt ongoing operations (whether backups or other higher priority jobs).

The proposed scheduling method was evaluated through extensive testing on thousands of Veritas Netbackup (PII redacted) customer backup policies with diverse potential intents. Our results confirm that, in contrast to traditional global optimization approaches, a more tailored, intent-driven scheduling framework can significantly improve the reliability of backup job management and minimize failures in complex, time-sensitive environments.

## Provenance

- Title: Intent-driven scheduling of backup jobs
- Authors: Souvik Dutta; Suri Brahmaroutu
- Publication date: 2024-12-25
- arXiv: 2501.14763v1
- URL: https://arxiv.org/abs/2501.14763v1
- License evidence: https://arxiv.org/html/2501.14763v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
