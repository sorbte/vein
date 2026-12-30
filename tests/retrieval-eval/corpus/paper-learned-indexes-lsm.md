## Abstract

LSM-tree-based data stores are widely used in industry due to their exceptional performance. However, as data volumes grow, efficiently querying large-scale databases becomes increasingly challenging. To address this, recent studies attempted to integrate learned indexes into LSM-trees to enhance lookup performance, which has demonstrated promising improvements. Despite this, only a limited range of learned index types has been considered, and the strengths and weaknesses of different learned indexes remain unclear, making them difficult for practical use. To fill this gap, we provide a comprehensive and systematic benchmark to pursue an in-depth understanding of learned indexes in LSM-tree systems. In this work, we summarize the workflow of 8 existing learned indexes and analyze the associated theoretical cost. We also identify several key factors that significantly influence the performance of learned indexes and conclude them with a novel configuration space, including various index types, boundary positions, and granularity. Moreover, we implement different learned index designs on a unified platform to evaluate across various configurations. Surprisingly, our experiments reveal several unexpected insights, such as the marginal lookup enhancement when allocating a large memory budget to learned indexes and modest retraining overhead of learned indexes. Besides, we also offer practical guidelines to help developers intelligently select and tune learned indexes for custom use cases.

## 3. Learned Indexes Revisited

Figure 2 . (A) to (F) present the data structures of data-clustered learned indexes and the general lookup procedure. Ic represents the intercept of the linear model, Sl is the slope, and K is short for the key. 

We revisit eight learned indexes in detail and assess their compatibility with LSM-tree systems. Broadly, we classify these indexes into two categories based on their data layout: data-clustered indexes , such as FITing-Tree, PGM, and RMI, and data-unclustered indexes , including LIPP and ALEX. As illustrated in Figure 2 , data-clustered indexes store key-value pairs in physically continuous blocks, whereas, as shown in Figure 3 , data-unclustered indexes do not. Instead, data-unclustered indexes require additional steps, such as traversing via pointers, to retrieve continuous key-value pairs. In the following sections, we first review the structures of the most representative data-clustered and data-unclustered indexes. We then analyze which indexes are most compatible with LSM-tree systems, followed by a theoretical analysis of the cost associated with each index.

3.1. Data Clustered Indexes

In this subsection, we review six well-known data-clustered learned indexes and their respective lookup procedures.

Piece-wise Linear Regression (PLR) ( Dai et al., 2020 ) , shown in Figure 2 (A), uses a greedy algorithm to divide a sorted array into segments based on a specified error bound, which represents the maximum allowable difference between the estimated and actual key positions. For each segment, PLR builds a linear model to predict the approximate position of a key. During a lookup, PLR first locates the segment containing the key by performing a binary search over the segments. It then uses the corresponding linear model to estimate the key’s position, denoted as appx_pos . Since the linear model ensures that the true key position lies within a range of [ appx_pos - error , appx_pos + error ]–where the error reflects the prediction tolerance–a binary search is performed within this range to find the exact key location.

FITing-Tree ( Galakatos et al., 2019 ) , shown in Figure 2 (B), uses a greedy algorithm to divide a sorted array into segments similarly based on a specified error bound. A linear model is built for each segment to predict the position of keys. To efficiently search through these segments, FITing-Tree uses a B+-tree to index the segments. When looking up a key, FITING-tree first traverses the B+-tree to locate the segment containing the key. It then uses the corresponding linear model to predict the approximate position. Since the linear model ensures that the true key lies within the range [ appx_pos - error , appx_pos + error ], a binary search is performed within this range to find the exact key location.

[节选到此，后续正文见来源 URL]

## 4. Exploring the Configuration Space of Indexing in LSM-trees

In this section, we are going to analyze the cost of LSM-compatible indexes to identify the tuning options that affect the read performance and memory consumption when applied to LSM-tree systems.

4.1. Configuration Space

To begin with, data-clustered indexes locate a key by first identifying the segment likely to contain it, then reading that segment from disk, and finally searching within it under a bounded error range, as illustrated in Figure 4 . The cost of the first step depends on the type of index used, since different index structures organize segment metadata differently. The second cost, related to I/O, is primarily determined by the error bound. Data-clustered indexes ensure that segment lengths do not exceed the error bound ( ), and thus, the I/O cost would not exceed , where is the size of an I/O block. The final cost stems from the in-segment search, typically performed using binary search, and is also governed by the error bound.
Based on this process, the two most critical factors to tune are:

Index Type. The choice of index structure has a direct impact on lookup speed and memory overhead. For example, FITing-tree uses a B+-tree to index segments, which offers faster lookups but incurs higher memory consumption than simpler alternatives like the sorted arrays used in PLR. Thus, selecting the appropriate index type involves balancing performance and memory usage.

Position Boundary. Once the approximate segment is identified, the LSM-tree must read it from disk. We define the “position boundary” as the range length of this segment, which is usually the error bound in the learned indexes. A smaller position boundary reduces I/O cost, which is often the dominant overhead in LSM-trees, but increases the number of segments, which raises memory usage. Tuning this boundary is therefore crucial for achieving an optimal tradeoff between I/O efficiency and memory consumption.

Beyond these two main factors, Index Granularity also plays an important role in determining the performance of learned indexes within LSM-tree systems. Modern LSM-tree implementations (e.g., LevelDB, RocksDB, PebblesDB ( Google, 2024 ; Facebook, 2024 ; Raju et al., 2017 ) ) often apply partial compaction strategies, where sorted runs are divided into multiple files (SSTables), and only some are compacted into the next level. In such cases, learned indexes are typically built at the SSTable level, meaning their position boundary is bounded by the SSTable size. Dai et al. ( Dai et al., 2020 ) suggest that coarser-grained indexing—such as level-grained models like LevelModel—can yield performance improvements of around 10% under read-heavy workloads. To examine this claim, we evaluate the performance of learned indexes built at varying SSTable sizes, as well as those constructed across entire levels instead of individual files.

[节选到此，后续正文见来源 URL]

## 5. Evaluation

Figure 6 . Latency and memory usage of different indexes under different position boundary under different datasets. 

Figure 7 . Query time breakdown 

Experiment Design. In this section, we evaluate the performance of learned indexes across various scenarios. First, we assess the memory-latency tradeoff in lookups to determine the effectiveness of replacing fence pointers with learned indexes and to identify the key factors affecting lookup performance. Next, we address a common concern about the additional training time introduced during compaction by running a write-only workload and measuring compaction time. Following this, we evaluate unique features of LSM-tree systems, such as the asymmetric read overhead across different levels and the impact on range lookups. Finally, we test the performance under mixed workloads using the YCSB benchmark to assess their effectiveness in real-world applications.

Datasets and Workload Setup We evaluate all the indexes on seven different datasets generated by the SOSD benchmark ( Marcus et al., 2020b ) : Random, Segment, Longitude, Longlat, Books, FB, and Wiki with their cumulative distributions shown in Figure 5 (a). Due to space constraints, we present results for the Random dataset in this paper. For a complete set of results on all datasets, please refer to our technical report ( tec, ) . Each dataset consists of 6.4 million key-value pairs, with 24-byte keys and 1000-byte values. In each experiment, we perform 1,000,000 operations.

Running Environment. 
We conduct our experiments on a machine running Ubuntu 22.04, equipped with an Intel Core i9-13900K CPU (36 MB L3 cache), 128 GB of memory, and a 2 TB NVMe SSD. All learned indexes are integrated into LevelDB, with the LSM-tree configured to use a leveling compaction policy, a size ratio of 10, and a 10-bit-per-key Bloom filter.

Settings of Learned Indexes. To evaluate the performance of fence pointers under different position boundaries, we adjust the data block size in LevelDB to generate varying numbers of fence pointers (abbr. FP) . For PLR, FITing-Tree (abbr. FT) , and PLEX, we directly vary the error bounds to control the position boundaries. For RMI, we follow the guidelines in ( Maltry and Dittrich, 2022 ) and use their RMILabs implementation, as recommended in the paper. This setup uses a two-level model tree. To vary the position boundary, we adjust the size of the second level, which in turn affects the position boundary.
For both RadixSpline (abbr. RS) and PGM, the error bounds can be adjusted to control the position boundaries. However, since both have additional parameters that affect their internal structure, these must also be fine-tuned for optimal performance. In PGM, the EpsilonRecursive parameter defines the error bound for internal nodes. We test various values, and find that EpsilonRecursive has little impact on PGM’s performance in LSM-tree systems. Therefore, we retain the default setting of . For RS, the RadixBits parameter controls the size of its radix table. After varying this value, we determine that offers the best tradeoff in LSM-tree systems, reducing memory usage while maintaining satisfactory performance.

Figure 8 . Impact of index granularity on point lookup. 

Figure 9 . Compaction time and breakdown. 

5.1. Analysis on Position Boundary

Observation 1 : Smaller position boundary positively reduces the latency for all indexes at the cost of increasing the memory usage. The efficiency of improving performance by adding memory budget varies from indexes, indicating the memory-latency tradeoff is very different. 

We vary the position boundary from 256 to 8 for each index and evaluate their performance under a point lookup workload consisting of 1,000,000 queries. We record both the lookup latency and memory usage, as shown in Figure 6 (A) and (B). Overall, decreasing the position boundary reduces lookup latency but increases memory consumption.

When the position boundary is held constant, all indexes exhibit nearly identical lookup latencies. This suggests that I/O dominates the cost of point lookups, while the time spent accessing the inner index and searching within a segment is relatively minor. As illustrated in Figure 7 (A) and (B), the I/O time required to fetch the segment from disk is approximately 10 times greater than the combined time for model prediction (including inner index access) and binary search within the segment. Although model prediction time increases slightly as the position boundary decreases (Figure 7 (B)), this increase is outweighed by the I/O reduction, resulting in an overall latency improvement for all indexes.

[节选到此，后续正文见来源 URL]

## 6. Discussion

In this section, we are going to conclude about the performance tradeoff of learned indexes on LSM-tree systems and how we can make them suitable for LSM-trees. The evaluation and analysis in the previous section have already found several observations regarding learned indexes in various aspects in the LSM-tree systems. To conclude, learned indexes showcase satisfactory memory-latency tradeoff in both range lookup and point lookup–using less memory and delivering stronger throughput, while the extra computation consumption for training is not remarkable, which demonstrates a superior potential of learned indexes to integrate learned indexes into LSM-tree systems. To help users understand more about having the best learned indexes in their LSM-tree systems, we are going to give three decision guidelines in the following.

6.1. Insights and Tuning Guide

Prioritize Position Boundary. In Section 4 , we identify three key factors that influence the performance of learned indexes in LSM-tree systems, with position boundary having the most significant impact on read performance while different index types only impact the memory-latency tradeoff. Though some learned indexes focus on optimizing prediction or segment lookup, which can show excellent results in memory-based systems, these advantages become less noticeable in LSM-tree environments. For example, even though PLR employs the simplest inner index structure, its memory-latency tradeoff remains desirable in most cases. This underscores that position boundary plays a more critical role in overall performance compared to prediction optimizations, suggesting that optimizing the model position boundary to a smaller range within the same memory budget is more important than improving the efficiency of indexing these learned models in LSM-trees.

Increase the Index Granularity. While index granularity (i.e., SSTable size) has less impact on performance than the position boundary, increasing granularity can still yield up to a 10% improvement in the memory-performance tradeoff across all learned indexes. By reducing the memory required to store index structures, larger SSTables make it possible to allocate more memory toward decreasing the position boundary, thereby enhancing lookup performance.
However, adopting a level-granularity model must be approached with caution, as it is only feasible when full merges are performed (i.e., merging an entire level into the next). Although full merges do not increase the overall write amplification ( Dayan et al., 2022 ) , they can lead to short-term spikes in resource usage, which may temporarily degrade foreground performance.

Wisely Allocate the Memory Budget. Since the performance gains diminish once the index size surpasses a certain threshold, allocating excessive memory to learned indexes is not optimal. Instead, allocate a balanced portion of memory to the indexes based on your total budget, and dedicate the remainder to other in-memory components, such as Bloom filters and write buffers, to enhance overall performance. Additionally, because read overhead at each level is not always proportional to the level’s capacity, using a uniform position boundary across all levels may not be the best approach. It is more effective to adjust the boundaries according to the specific query distribution.

6.2. Future Direction

Simply integrating existing learned indexes into LSM-tree systems is not the final step in learned index research. Based on our findings, there are two promising directions for further exploration: (1) developing a more sophisticated algorithm for dynamically allocating memory budgets for learned indexes, taking into account workloads, query distribution, and dataset characteristics to optimize the memory-latency tradeoff, and (2) incorporating learned indexes into the broader optimization of LSM-tree design space, such as in systems like Dostoevsky ( Dayan and Idreos, 2018 ) , Wacky ( Dayan and Idreos, 2019 ) , and Moose ( Liu et al., 2024 ) . The first direction arises from our observation of the imbalance between read overhead and memory consumption at different levels. The second direction addresses a gap in recent LSM-tree design studies, which largely overlook the role of indexes, especially learned indexes. Given the strong memory-latency tradeoff demonstrated by learned indexes, considering them in the LSM-tree design configuration may lead to valuable optimization insights.

## 8. Conclusion

In this study, we have conducted a comprehensive theoretical and practical evaluation of integrating learned indexes into LSM-tree systems. We begin by revisiting existing learned indexes and analyzing their expected costs to identify key factors that influence LSM-tree performance. Through rigorous evaluations under various conditions, we have derived several design guidelines tailored to LSM-tree systems and provide practical insights for optimizing their performance.

## Provenance

- Title: Evaluating Learned Indexes in LSM-tree Systems: Benchmarks,Insights and Design Choices
- Authors: Junfeng Liu; Jiarui Ye; Mengshi Chen; Meng Li; Siqiang Luo
- Publication date: 2025-06-10
- arXiv: 2506.08671v1
- URL: https://arxiv.org/abs/2506.08671v1
- License evidence: https://arxiv.org/html/2506.08671v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
