## Abstract

OLTP has stringent performance requirements defined by Service Level Agreements. Transaction response time is used to determine the maximum throughout in benchmarks. Capacity planning tools for OLTP performance are based on queueing network models for hardware resources and database lock contention has a secondary effect on performance. With ever increasing levels of e-commerce and surges in OLTP traffic we discuss the need for studies of database workloads to develop more realistic lock/latch contention models. Predictive formulas to model increased load leading to thrashing for txns with identical and nonidentical steps are presented. We review concurrency control methods to reduce the level of lock/data conflicts in high contention environments.

## III Analysis with a Single Txn Class

Given that the lock conflict probability at txn arrival rate arrival is known,
then for can be estimated as follows:

(4) 

This is because of the variation of the mean number of held by increased mean number of active txns
according to Little’s result [ 23 ] in Eq. ( 1 ),
where is the mean txn response time.

It is assumed that there has been no change in txn lock request pattern and the database size has not changed,
but in a banking application the increase in is usually due to an increase in the number of bank customers,
sometimes due to bank mergers resulting in an increased number of customer records ( ).
The increased level of activity is then by the increased number of customers.

To quantify the effect of increased txn arrival rates on lock contention in an open QN model consider
a Poisson arrivals at rate to a computer system with devices:
CPU and two disks with equal service demands milliseconds - ms.
and utilization factors ,
The mean txn response time is then:

Doubling the txn arrival rate: ,
results in and 
Referring back to Eq. ( 4 ) 

The maximum Degree of MultiProgramming - DMP ( ) is determined by memory size
and may limit the maximum throughput determined by the Asymptotic Job Bound - AJB [ 23 ] . 
Txns Per Second - TPS.

For the proposed balanced computer system with devices
with jobs txn throughput is given as [ 23 ] :

The minimum MPL ( should be large enough to process txns with its current arrival rate ( ):

(5) 

In addition to txn throughput it is important meet txn response time requirements,
which is the sum of device residence times and possibly delay in memory queue before activation.
An important consideration is the database buffer hit ratio and also the flush rate,
which is estimated for MySQL databases in [ 27 ] 

The discussion can be extended to multiple txn classes to determine the DMP
and the speed of computer devices to meet response time requirements by SLA.
Txn classes may run in Message Processing Regions - MPRs assigned to them,
which restrict their degree of concurrency and hence the lock contention in DBRs accessed by them.

There is a need to characterize the service demands of txns in utilizing hardware resources
to analyze the respective QN model using tools such as IBM’s Systems management Facilities - SMF 
which includes Resource Measurement Facility - RMF .
SMF and RMF measurements are used as inputs to BEST/1 [ 4 ] and MAP [ 23 ] capacity planning tools.
Transaction Processing Council - TPC has defined multiple benchmarks,
such as order-entry TPC-C OLTP benchmark [ 58 ] , which have been used in performance studies,
but introduces a low level of lock contention.

## V Degradation in Txn Response Time Due to Lock Contention

When in a txn processing system with txn arrival rate 
with txn response times a fraction of txns are blocked,
so that the fraction of time txns are active is .

(10) 

There are txn classes where the txn class determines the number of requested X-locks,
so that the mean number of requested locks is .
Given that , probability of lock conflict,
and the mean waiting time per lock conflict normalized by mean txns response time .
Assuming that all lock conflicts are with active txns at level 1
and the normalized delay is define 
where 
and setting we have the following quadratic equation:

(11) 

Since when only the negative root of the quadratic is acceptable
and a solution exits for 

(12) 

The analysis in [ 46 , 50 ] considers a closed system with txns a
which allows variable size txns, but ignores deadlocks leads to a cubic equation in .
The fraction of blocked txns can be expressed as ,
is the mean number of lock requests per txns,
the probability of lock conflict,
and is the normalized mean waiting time per lock conflict.
The probability of blocking at level and by an active txn
at level is given by Eq. 13 

(13) 

So that the mean waiting time at level and overall waiting time is:

(14) 

Multiplying both sides of the later equation with ,
assuming an infinite number of blocking levels. and simplifying:

(15) 

The cubic equation as shown in Fig. 1 
has a solution for and 
The system becomes susceptible to thrashing for ,
but attains a maximum throughput at .

Fig. 1: Cubic equation specifying fraction of blocked txns. 

When the per step processing times are different in addition to 
we need the fraction of lock conflicts with blocked txns ,
where ,
where is the average number of locks held by active txns [ 46 , 50 ] .
The mean waiting time due to txn blocking ) is expressible
as the mean waiting tine with respect to an active txn .
Multiplying both sides by yields:

(16) 

Iteration is used until convergence is attained with respect to .
At peak throughput which corresponds to .
The Conflict Ratio - CR is the ratio of the total number of locks held by all txns
and those held by blocked txns or [ 25 ] , [ 60 ] ,
It is easy to show that ,

This analysis was extended to HDAM in [ 51 , 54 ] ,
but is not repeated here for the sake of brevity.
was observed in experiments to be in the range (1.26-1.60)
which is consistent with [ 60 ] .

## VI Methods to Reduce Lock Contention

Wait-Die - WD & Wound Wait - WW methods: 
These two methods were proposed in the context of distributed databases in [ 32 ] .
Consider txn which requests a lock held by .
In the case of WD if has a higher priority than , i.e., it is older,
it is allowed to wait, otherwise it is aborted.
In the case of WW if has the higher priority than then is aborted,
otherwise waits.

No Waiting - NW Method: 
The NW or Immediate Restart (upon lock conflict) policy was
an exercise in analytic modeling of CC methods discussed in [ 41 ] .
It is surprisingly one of three methods considered in [ 1 ] .
A generalization of NW aborts a txn after a certain number of attempts following delays [ 6 ] .

Cautious Waiting - CW Method: 
Txn is aborted when it encounters a lock conflicts with a blocked txn [ 17 ] .

is restarted after a delay or by applying restart waiting,
i.e., their restart is delayed until conflicting txns complete and release their locks [ 47 ] ,

Running Priority - RP Method: 
A blocked txn blocked by 
when it causes a lock conflict with an active txn [ 9 ] .
In symmetric RP an active txn blocking another txn ( ) is aborted
when it itself is blocked ( [ 11 , 12 ] ,
thus deadlocks qre prevented.
At the cost of wasted processing due to txn aborts and restarts
RP can attain a higher txn throughput than 2PL with blocking.
RP was analyzed as part of a unified framework for
restart-oriented locking methods in [ 49 , 56 ] .
The performance of restart-oriented locking methods was compared using simulation in [ 55 ] .

Adaptive Method: 
The conflict-ratio - CR which is defined as the ratio
of mean number of locks held by txns ( )
and locks held by blocked txns ( ), so that
defined in [ 25 , 26 ] .
When the admission of new txns is suspended.

Optimum DMP Method: 
If the number of executing txns equals to the optimum DMP suspend the admission of new txns [ 26 ] .

Half-and-Half Method: 
This method was developed by experimenting with the simulation model in [ 1 ] ,
which compares the performance of standard locking, no waiting or immediate restart and OCC die policies..
When the fraction of blocked mature txns which have acquired 25% of their locks exceeds 0.5:
it suspends the admission of new txns and cancel one or more blocked txns.

Feedback Method: 
Two algorithms for adaptive adjustment of an upper bound for the concurrency level
are proposed and compared via simulation in [ 15 , 15 ] .
The incremental steps algorithm increases the DMP up to the point the performance degrades.
In fact according to simulation studies of txns with equal step-lengths in [ 50 ] 
has shown that the onset of thrashing takes many txn completions,
but it is attained sooner for txns with higher variability in size.
The second algorithm is based on a parabola approximation of the performance function
(throughout versus DMP): .
Parabola’s maximum is designated the load threshold if .
If the throughput has increased in the last interval increase DMP and vice-versa.

Critical Data Contention Load: 
For txns with equal step sizes DMP reaches a critical value ,
beyond which the system is susceptible to thrashing.
The system throughput reaches its peak throughout at ,
which can be monitored for load control [ 46 , 48 , 50 ] 

Txns with unequal per step processing times: 
The analysis in [ 46 ] of dynamic locking with equal per step processing times
was extended to unequal processing in [ 48 , 50 ] .
The analysis requires an additional parameter ,
which is the fraction of lock conflicts with blocked txns
At peak throughput regardless of txn size distribution .
is related to the conflict-ratio which was noted earlier.

Wait-Depth Limited - WDL Method: 
Similarly to the RP method WDL aborts blocked txn blocking active txns,
but WDL takes into account txn progress based on a count of acquired locks [ 11 , 12 ] ,
thus an active txn may be aborted if it has made little progress in .
It outperforms all other known methods in simulation and analytic studies.
It can be implemented by modifying the Internal Resource Lock Manager - IRLM 
in the case of IBM’s MVS OS [ 4 ] which is now z/OS.

Table-driven Load Control for HDAM: 
The tables in [ 54 ] provide acceptable peaks for compositions of dominant txn classes
and can be used for setting up DMPs for txn processing.
For two txn classes competing for the X-locks of a DBR a limit may be set on the sum of their DMPs.
More complex examples are given in [ 54 ] .

[节选到此，后续正文见来源 URL]

## VII Conclusions

Given the SLAs associated with OLTP systems it is important
to ensure that their performance is satisfactory.
In addition to hardware resource contention,
software resource contention is also important.
Both latch and lock contention are important

We have outlined a methodology to study the effect of increased txn arrival rate
or increased degree of concurrency on database lock contention.
This is important since in a poorly designed system such
as early editions of IBM’s DB2 with page level locking
constrained the maximum throughout attainable by IBM mainframes circa 1990s
(private communication from IBM Fellow Dr Rick Baum, 1990).

The RP and WDL methods have been shown to attain higher txn throughputs
than strict 2PL at the cost of extra CPU processing.
Restarted txns are expected to find the data required for their processing in the database buffer,
a feature not taken into account in some studies of concurrency control methods.
WDL applied to HDAM should be applied over multiple txn classes accessing a high contention DBR.
Only locks accessing that DBR should be taken into account in deciding which txn to abort.

Measurements from high performance txn processing systems to gain insight into their
in developing analytic models for concurrency control.
Analysis with measured parameters should then be validated against higher level performance measures,
such as response times.
The use of database logs in [ 27 ] was an ambitious study
to obtain HDAM parameters twenty years after the publication.
The author hopes that more extensive studies of OLTP access patterns
will be carried out to develop performance prediction tools
taking into account hardware and data (lock and latch) contention.

Of interest are CC mechanisms for post-relational databases,
which include multidimensional databases, column databases,
object-relational databases, NoSQL, flat file databases and others.

## Provenance

- Title: Heterogeneous Data Access Model for Concurrency Control and Methods to Deal with High Data Contention
- Authors: Alexander Thomasian
- Publication date: 2024-04-02
- arXiv: 2404.02276v1
- URL: https://arxiv.org/abs/2404.02276v1
- License evidence: https://arxiv.org/html/2404.02276v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
