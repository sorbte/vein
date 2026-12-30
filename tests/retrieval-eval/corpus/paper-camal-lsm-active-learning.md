## Abstract

We use machine learning to optimize LSM-tree structure, aiming to reduce the cost of processing various read/write operations. We introduce a new approach Camal, which boasts the following features: (1) ML-Aided: Camal is the first attempt to apply active learning to tune LSM-tree based key-value stores. The learning process is coupled with traditional cost models to improve the training process; (2) Decoupled Active Learning: backed by rigorous analysis, Camal adopts active learning paradigm based on a decoupled tuning of each parameter, which further accelerates the learning process; (3) Easy Extrapolation: Camal adopts an effective mechanism to incrementally update the model with the growth of the data size; (4) Dynamic Mode: Camal is able to tune LSM-tree online under dynamically changing workloads; (5) Significant System Improvement: By integrating Camal into a full system RocksDB, the system performance improves by 28% on average and up to 8x compared to a state-of-the-art RocksDB design.

## 3. Camal Overview

Table 1 . Operation percentages in 15 training workloads. 

No. 
1 
2 
3 
4 
5 
6 
7 
8 
9 
10 
11 
12 
13 
14 
15 

: 
25 
97 
1 
1 
1 
49 
49 
49 
1 
1 
1 
33 
33 
33 
1 

: 
25 
1 
97 
1 
1 
49 
1 
1 
49 
49 
1 
33 
33 
1 
33 

: 
25 
1 
1 
97 
1 
1 
49 
1 
49 
1 
49 
33 
1 
33 
33 

: 
25 
1 
1 
1 
97 
1 
1 
49 
1 
49 
49 
1 
33 
33 
33 

unimodal 
bimodal 
trimodal 

Algorithm 1 Camal overview 

Input: Workloads to be tuned 

Output: Tuned configurations 

1 
Collect training samples by decoupled active learning (see Section 4 and Algorithm 2 ). 

2 
Train ML cost models with (see Section 7 ). 

3 
Get tuned configurations from ML models. 

4 
if is scaled-up then 

     
5 
Get with extrapolation strategy (see Section 5 ). 

6 
if is dynamic then 

     
7 
Get with dynamic mode (see Section 6 ). 

8 
return 

This section introduces Camal , outlined in Algorithm 1 , where an ML model estimates LSM-tree costs for given workloads and identifies desired parameter settings for enhanced performance. As shown in Figure 3 , in its training phase, Camal first decouples the sampling space and identifies the theoretical optimum using a complexity-based model. Following this, it integrates an ML model to facilitate an active learning cycle, where the model is continuously iterated to select subsequent samples. To address data growth, we introduce an extrapolation strategy that extends the desired parameters to testing scenarios with larger data sizes without the need for retraining. Both of these methods are designed to reduce training costs. Additionally, to meet practical demands, we apply the extrapolation strategy to enhance Camal for dynamic environments, which also includes equipping LSM-trees with the ability to dynamically adapt to changing parameters.

[节选到此，后续正文见来源 URL]

## 4. Decoupled Active Learning

Algorithm 2 Decoupled active learning 

Input: Set of training workloads 

1 
Initialize the set of training samples 

2 
foreach do 

     
3 
Get theoretical optimal size ratio 

     
4 
Get neighbour range around 

     
5 
foreach do 

         
6 
Execute database instance with 

         
7 

         
8 
/* is LSM-tree parameters*/ 

         
9 
/* is system latency */ 

     
10 
Train the ML model using 

     
11 
Get practical desired by the ML model 

     
12 
Get theoretical optimal buffer with fixed 

     
13 
Get neighbour range around 

     
14 
foreach do 

         
15 
Execute database instance with 

         
16 

17 
return 

Decoupled active learning aims to decouple each individual parameter from the complex I/O model to ease the sampling of a single parameter at each round. In particular, given a configuration space that consists of all tunable parameters, we select a parameter to analyze first, if there exists an optimal solution for , such that

(3) 

where is the cost function, and denotes an orthogonal relationship. Essentially, the first equation implies that is an optimal solution to for the cost function 1 1 
1 

The partial derivative at the optimal value is zero. , whereas the second expression indicates that the optimal solution does not depend on other tunable parameters in the configuration space. As such, we can safely determine the optimal setting for parameter first (in Camal , we use machine learning to help calibrate the setting, see Section 7 ) and then shrink the configuration space to by eliminating the dimension of (which has been fixed as ). The process then repeats in the newly reduced dimension .

The process for setting each parameter involves several key steps. Initially, we formulate a cost function related to the parameter. Next, we proceed to solve the derivative of this function, obtaining a theoretical optimum. This theoretical optimum establishes an effective sampling range centered around the optimum to encompass the practical desired solution close to this range. The underlying theoretical basis for this approach is based on the following lemma:

Lemma 4.1.

[节选到此，后续正文见来源 URL]

## 6. Dynamic System Mode

Figure 4 . Running example of the dynamic system mode. We employ a lazy transition strategy to keep the transition cost lower. 

Workloads can be dynamic. This section discusses how to adapt Camal to workload shifts. Assume that we have a current workload represented by and an expected next workload . Our method initially sets the desired parameters , , and for workload , and then uses the extrapolation strategy to estimate the desired parameters , , and for workload . In the interval between these workloads, we incrementally adjust the size ratio at each compaction, and change the bit per key for Bloom filters when creating new runs. This approach enables a gradual shift of the settings, aligning with the evolving workloads and ensuring continued optimization.

To achieve the dynamicity, we propose a dynamic LSM-tree design, capable of lazy dynamically adjusting the size ratio and memory allocation. Specifically, regarding the size ratio and memory buffer, their impact manifests chiefly through their ability to reshape each level’s capacity. This changing process is guided by a common principle:

• 

Firstly, in cases where the target size for a level is less than its present size, we employ a strategy of compacting data from shallower levels into deeper ones to align with the desired level size. This is done during standard compactions. As a result, this often means that when compaction is triggered, some files from the current level are moved to the next level, also leading to more frequent compaction.
For example, Figure 4 illustrates four states of the dynamic LSM-tree, reflecting the process of parameter changes during LSM-tree compactions in response to workload changes. Initially, the size ratio is 2, and the memory buffer is allocated 10MB. Level 1 (L1) contains 20MB and has a filter of 8 BPK, while Level 2 (L2) holds 40MB, also with a filter of 6 BPK. In the second state, we see an adjustment in the size ratio, with L1 expanded to 30MB and L2 to 90MB, suggesting compactions have occurred allowing for increased data volume per level.

•

[节选到此，后续正文见来源 URL]

## 10. Conclusion

We present Camal , a complexity-analysis driven ML-aided tuner for LSM-tree based key-value stores. The core idea is to use machine learning to model the actual cost of workloads while using both theoretical analysis and active learning paradigm to help prune the sampling space. Compared to well-tuned RocksDB, Camal achieves an average reduction in system latency by 28%. Moreover, it significantly reduces training costs by up to 90% compared to conventional ML approaches, thereby enhancing practical usability.

Acknowledgements.

This research is supported by NTU-NAP startup grant (022029-00001) and Singapore MOE AcRF Tier-2 grant MOE-T2EP20223-0004. We thank the anonymous
reviews for their valuable suggestions.

## Provenance

- Title: CAMAL: Optimizing LSM-trees via Active Learning
- Authors: Weiping Yu; Siqiang Luo; Zihao Yu; Gao Cong
- Publication date: 2024-09-23
- arXiv: 2409.15130v1
- URL: https://arxiv.org/abs/2409.15130v1
- License evidence: https://arxiv.org/html/2409.15130v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
