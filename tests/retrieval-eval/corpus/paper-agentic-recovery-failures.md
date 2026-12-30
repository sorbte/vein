## Abstract

As language model agents are applied to real world problems of increasing complexity, they will be expected to formulate plans across large search spaces. If those plans fail for reasons beyond their control, how well do language agents search for alternative ways to achieve their goals? We devise a specialized agentic planning benchmark to study this question. Each planning problem is solved via combinations of function calls. The agent searches for relevant functions from a set of over four thousand possibilities, and observes environmental feedback in the form of function outputs or error messages. Our benchmark confronts the agent with external failures in its workflow, such as functions that suddenly become unavailable. At the same time, even with the introduction of these failures, we guarantee that the task remains solvable. Ideally, an agent's performance on the planning task should not be affected by the presence of external failures. Overall, we find that language agents struggle to formulate and execute backup plans in response to environment feedback. While state-of-the-art models are often able to identify the correct function to use in the right context, they struggle to adapt to feedback from the environment and often fail to pursue alternate courses of action, even when the search space is artificially restricted. We provide a systematic analysis of the failures of both open-source and commercial models, examining the effects of search space size, as well as the benefits of scaling model size in our setting. Our analysis identifies key challenges for current generative models as well as promising directions for future work.

## 3 Hell-or-High-Water: an Interactive Backup Planning Benchmark

3.1 Task Description

The general workflow for any given problem is as follows.
The agent is presented with a description of the problem and a set of 4450 functions to potentially call.
To navigate the large set of functions, we provide a semantic search tool to find and learn about available functions.
If the agent uses the search tool by generating a query and executing the search tool, it will be provided with a retrieved set of functions and associated documentation relevant to the search query.
The agent can then choose to either execute observed functions or look for other functions with a revised search query.
If the agent chooses to try any of the observed functions, it must write code to execute those functions.
After the code is executed, the agent observes the output and plans the next action accordingly.
We provide a full trace in § F and more details regarding function search in § A .

In our benchmark, the agent interacts with our environment via the CodeAct framework ( Wang et al., 2024b ) .
CodeAct is an extension of ReAct ( Yao et al., 2023 ) , a prompting strategy where a language agent alternates between verbalized reasoning and taking actions on an environment.
In CodeAct, the actions are concretely defined as executable blocks of code.
The workflow is similar to that of using a Jupyter notebook, where a kernel executes one block of code at a time.
By working in the modality of code, an LLM is theorized to better adhere to logical patterns of thought ( Li et al., 2024 ) .
Thus, in our benchmark, each action an agent takes is expressed as a block of code, and each action is preceded by verbalized rationalization and planning.
We view this workflow as blending traditional tool-use/reasoning approaches with code generation.

Studying external errors. 
So far we have outlined the agent’s workflow under fault-free conditions.
Recall that the agent must call the available Python functions to complete the task.
If we throw errors during the agent’s workflow, then we create external errors thereby inducing conditions requiring backup planning.
By controlling when and how we throw errors, we can study the effect of external errors on language agent performance.
We describe this process in § A .

3.2 Benchmark Construction

Figure 2: Benchmark creation pipeline. The “function sets” refer to groups of functions that together can be used to solve a given question: one direct solution involving a single function, and one composition of two or more functions that achieve the same result.

[节选到此，后续正文见来源 URL]

## 4 Main Experiments

4.1 Experimental Setup

We provide empirical analysis of language model agent performance on recovering from external errors and identifying valid backup plans.
Although there exist multiple ways to achieve the correct answer, we ensure that the agent encounters an external error (§ A ). 6 6 
6 

Note that number of tool calls involved in the backup plan can vary. We show that this variable does not affect the difficulty of a problem 

Models. 
We evaluate a wide range of LLMs in various sizes.
Open weight models tested include Llama-3.1-Instruct, Llama-3.3-Instruct ( Dubey et al., 2024 ) , and Qwen-2.5-Instruct ( Qwen et al., 2025 ) . Proprietary models include Gemini-2.0-Flash and GPT-4o. All models were tested using greedy decoding for consistency.
An analysis of the effect of model size on performance is in § 5 

Evaluation procedure. The models are evaluated by comparing their final prediction to the reference (human) answer, which is derived deterministically from the underlying SQL.
Since the reference query produces the same output as a correct sequence of function calls, we can verify a solution’s correctness simply by comparing it to the output of the reference query.
In practice, an agent may provide a solution that is different from but functionally equivalent to the expected solution.
For instance, the agent may choose to give the solution ‘‘John Doe’’ when the expected solution is [{‘‘Name’’: ‘‘John Doe’’}].
We handle these cases by applying deterministic post-processing to the final answers, in order to avoid unfairly penalizing models that do not strictly adhere to the expected type of the output.
For each model we report the accuracy and standard error. 7 7 
7 

Standard error here is derived from a bootstrapped confidence interval (0.95) of the accuracy using the scipy library 

4.2 Main Results

The results for the most difficult version of our benchmark, which requires language model agents to execute searches to find suitable functions from among thousands of candidates, are reported in Table 1 .

Model 
External errors (N) 
External errors (Y) 
Acc. decrease 

Gemini 2.0 (Flash) 

42.4% 

GPT 4o 

36.5% 

Llama 3.3 (70b, Instruct) 

39.2% 

Llama 3.1 (70b, Instruct) 

44.9% 

Qwen 2.5 (72B, Instruct) 

44.9% 

Table 1: Functional correctness (accuracy) in the open-world setting where language agents must use a search function to retrieve relevant tools. All evaluated models exhibit a significant degradation in performance in the face of external errors. 

Figure 3: Closed world performance with a fixed set of functions provided in the context and no search tool. We show performance as the number of distractors is varied, both with ( True ) and without external errors ( False ) . While fewer distractors corresponds to better performance, the ability to form a backup plan in the face of external errors decreases as the size of the search space increases .

Discussion. 
The difference in performance between Llama-3.3 and Llama-3.1 is interesting, since these models are from the same family and perform quite similarly across certain common benchmark tasks such as MMLU. However, some of the largest improvements for Llama-3.3 are in instruction-following capabilities, coding and reasoning capabilities, achieving 92.1 on IFeval ( Zhou et al., 2023 ) , 88.4 on HumanEval ( Chen et al., 2021 ) , and 77.0 for MATH ( Hendrycks et al., 2021 ) compared to 87.5, 80.5, and 67.8 respectively for Llama-3.1. 8 8 
8 

https://www.llama.com/ These improvements might partially explain the difference in performance on our benchmark, which requires robust instruction-following and reasoning capabilities.

Closed world experiments. Searching a large set of thousands of candidate functions introduces a significant challenge, on top of the challenge of forming backup plans. As an ablation of the impact of search, we experiment with a closed-world setting with a fixed number of functions that are provided upfront in the context. In these experiments, there is no search tool, and all functions necessary to address each question are provided, along with a varying number of distractors —extraneous functions not involved in the solution to the problem but provided in the prompt. These results are reported in Figure 3 . Overall accuracy is significantly higher in this setting, but performance degrades to levels similar to those of the search setting (under 40% for distractors for Qwen2.5) in the face of external errors. We note that without distractors (when the number of functions is in the -axis), Qwen2.5 suffers only slight degradation from the introduction external errors, suggesting that the size of the search space plays an important role in the difficulty of our benchmark.

## 5 Further Analysis

Error Analysis. We analyze erroneous agent trajectories and categorize them with the following taxonomy—(1) search failures , where the correct tool never shows up in search results, (2) ID failures , where the correct tool shows up in search results, but the agent never uses it, (3) chaining failures , where the agent identifies one tool but not the other, or uses tools out of order, and (4) tool use failures , where the agent tries the correct tool, but gives up on using it correctly.

Model 
Total failures 
Search 
ID 
Chaining 
Tool use 

Gemini 2.0 (Flash) 
489 
57.1 
25.5 
12.3 
6.14 

GPT 4o 
511 
52.6 
24.6 
8.61 
14.1 

Llama 3.3 (70b, Instruct) 
496 
66.3 
11.9 
13.9 
7.86 

Llama 3.1 (70b, Instruct) 
495 
59.3 
18.0 
11.7 
10.9 

Qwen 2.5 (72B, Instruct) 
637 
60.5 
26.4 
7.06 
6.12 

Table 2: Breakdown of agent trajectory errors by type (in percent) for the results in Table 1 . Tool searching is the most common point of failure for all models tested. 

In the tool search setting, failure to find correct tools accounts for between 53% and 66% of the failures, followed by failure to select those tools when they appear in search results.
Search errors may be explained in part by a failure to adequately compose queries reflecting the right information – a critical capability for agents interacting with large search spaces.

Tools 
Total failures 
ID 
Chaining 
Tool use 

3 
211 
32.7 
16.1 
51.2 

9 
332 
45.8 
23.8 
30.4 

27 
451 
54.8 
16.9 
28.4 

81 
510 
54.9 
15.5 
29.6 

Table 3: Breakdown of agent trajectory errors by type (in percent) for Gemini results in Figure 3 . The percentage of tool searching errors increases with the total number of tools in the search space. For large search spaces finding the right tools is more difficult than calling them in the right order 

In the closed-world setting, to investigate the performance decrease as search space is increased, we apply our taxonomy to the Gemini-2 results. As the search space increases, the share of identification failures increases from 32.7% at 3 tools to 54.8% at 81 tools, suggesting that failure to recognize the correct tool(s) when provided is connected to this performance decrease. These results suggest that chaining tools together is less challenging than finding them in the first place.

[节选到此，后续正文见来源 URL]

## 6 Discussion and Conclusion

Main findings. We find that language agents are not able to reliably incorporate feedback from the environment and identify backup plans.
In the context of our benchmark, this is surprising for two main reasons.
First, when a failure occurs, the feedback from the environment is quite explicit (e.g., ‘‘function_987 is currently unavailable. Please try a different function.’’).
Second, our comparisons include LLMs which are specifically developed for applications such as the ones studied in this paper.
For example, Google Gemini 2.0 features ‘‘action-capabilities, [...], long context understanding, complex instruction following and planning, compositional function-calling,’’ 9 9 
9 

Gemini 2.0 blog post but, while it performs best among the LLMs we compare—performing 11 points better than GPT-4o in the no failure setting—Gemini 2.0 still has a sharp drop in accuracy when forced to explore alternate solutions.
Model scale also does seem to matter; in the category of open-weight models, the 70B parameter configurations perform drastically better than smaller ones.

Future work. Why are language agents unable to adapt effectively to unexpected feedback? Our analysis uncovers some common issues among LLMs ( Jiang et al., 2025 ) . Since our benchmark involves new functions, the biases of the language agents may be quite harmful due to the need to adapt to novel situations. For example, Figure 5 shows markedly different behavior for two otherwise similar models, which may suggest that training biases are overriding the behavior of the model, even when faced with clear-cut feedback from the environment. It would also be interesting to explore whether recent thinking/reasoning models display improved fault-tolerance.
Our preliminary experiments with thinking models suggested that they may require different prompting strategies; however, their increased cost precluded a more detailed analysis.

Memory. We highlight that our context window itself serves as a form of episodic memory for the agent, in which past attempts, mistakes, and reflections are kept in-context over the course of solving a problem for the benefit of the agent. However, agentic workflows can incorporate memory that persists across episodes for the purpose of lifelong learning ( Shinn et al., 2023 ) . While we recognize that persistent memory and lifelong learning are an important next-step in the improvement of agentic capabilities, the purpose of our benchmark is to enable research in improving backup planning. Therefore we leave exploration of persistent memory to future research.

Limitations. We do not evaluate the latest commercial models due to cost. For dataset creation, our work builds on the Spider text-to-SQL benchmark ( Yu et al., 2018 ) . Although Spider has been relatively widely used and has undergone improvements and revisions, we find that it is imperfect and contains instances of under-specified questions, as well as data quality issues such as empty tables, which we had to manually filter out. Nonetheless, by basing our benchmark on human-generated source data, we can verify if generated answers match the reference without being prescriptive about the solution, which is important for our research questions. As previously mentioned, we find that the studied LLMs can be sensitive to the prompt specification. Therefore, we use an established prompting framework based on ReAct , but we acknowledge that further LLM-specific prompt design could improve the performance of specific LLMs. Additionally, most SOTA models are trained to use specific prompt templates for tool-calling. However, these templates are not standardized across models. To control for these differences, and to make implementation tractable, we use the default instruction following capability of these models instead of custom tool-calling functionalities. We hope that our work motivate future work in improving the fault-tolerance of LLMs, via prompt design or more fundamental training changes.

## Provenance

- Title: Hell or High Water: Evaluating Agentic Recovery from External Failures
- Authors: Andrew Wang; Sophia Hager; Adi Asija; Daniel Khashabi; Nicholas Andrews
- Publication date: 2025-08-14
- arXiv: 2508.11027v1
- URL: https://arxiv.org/abs/2508.11027v1
- License evidence: https://arxiv.org/html/2508.11027v1 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
