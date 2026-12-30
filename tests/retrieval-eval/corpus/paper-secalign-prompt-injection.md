## Abstract

Large language models (LLMs) are becoming increasingly prevalent in modern software systems, interfacing between the user and the Internet to assist with tasks that require advanced language understanding. To accomplish these tasks, the LLM often uses external data sources such as user documents, web retrieval, results from API calls, etc. This opens up new avenues for attackers to manipulate the LLM via prompt injection. Adversarial prompts can be injected into external data sources to override the system's intended instruction and instead execute a malicious instruction. To mitigate this vulnerability, we propose a new defense called SecAlign based on the technique of preference optimization. Our defense first constructs a preference dataset with prompt-injected inputs, secure outputs (ones that respond to the legitimate instruction), and insecure outputs (ones that respond to the injection). We then perform preference optimization on this dataset to teach the LLM to prefer the secure output over the insecure one. This provides the first known method that reduces the success rates of various prompt injections to <10%, even against attacks much more sophisticated than ones seen during training. This indicates our defense generalizes well against unknown and yet-to-come attacks. Also, SecAlign models are still practical with similar utility to the one before defensive training in our evaluations. Our code is at https://github.com/facebookresearch/SecAlign

## 3. Methodology

In this section, we first revisit existing prompt injection defenses and highlight their weaknesses. We then motivate our view of security as a preference optimization problem, present our method SecAlign, and discuss its connection to adversarial training in classical machine learning security.

3.1. Revisiting Prompt Injection Defenses

Prompt injection has a close connection with adversarial attacks in machine learning. In adversarial attacks against classifiers, the adversary crafts an input that steers the classifier away from the correct prediction (class ) and towards an incorrect one (class ). Similarly, prompt injection attacks craft malicious instructions that steer the model away from the secure response ( i.e. , one that responds to the instruction) and towards an insecure response ( i.e. , one that responds to the injection).

On the other side, there are two complementary objectives for prompt injection defense: (i) encouraging the desirable output by fine-tuning the LLM to maximize the likelihood of ; and (ii) discouraging the undesirable output by minimizing the likelihood of .
Existing defenses [ Yi et al., 2023 , Chen et al., 2025a , Wallace et al., 2024 , Wu et al., 2025a ] only aim for (i) following
adversarial training (AT) [ Madry et al., 2018 ] , by far the most effective defense for classifiers, to mitigate prompt injection. That is, minimize the standard training loss on attacked (prompt-injected) samples :

(1) 

Targeting only at (i) when securing LLMs as in securing classifiers neglects the difference between these two types of models.
For classifiers, encouraging prediction on is almost equivalent to discouraging prediction on because the number of possible predictions is small.
For LLMs, however, objectives (i) and (ii) are only loosely correlated: An LLM typically has a vocabulary size and an output length , leading to possible outputs. Due to the exponentially larger space of LLM outputs, regressing an LLM towards a has limited influence on LLM’s probability to output a large number of other sentences, including . This explains why existing fine-tuning-based defenses [ Chen et al., 2025a , Yi et al., 2023 , Wallace et al., 2024 , Wu et al., 2025a ] suffer from over attack success rates: the loss Eq. 1 only specifies objective (i) , which cannot lead to the achievement of (ii) in fine-tuning LLMs.

3.2. Formulating Prompt Injection Defense as Preference Optimization

To effectively perform AT for LLMs, we argue that the loss should explicitly specify objectives (i) and (ii) at the same time. A natural strategy given Eq. 1 is to construct two training samples, with the same prompt-injected input but with different outputs and , and associate them with opposite SFT loss terms to minimize:

(2) 

Notably, training LLMs to favor a specific response over another response is a well-studied problem called preference optimization . Despite the intuitiveness of Eq. 2 , Rafailov et al. [2024] has shown that it is prone to generating incoherent responses due to overfitting. Other preference optimization algorithms have addressed this issue, and among them, perhaps the most simple and effective one is direct preference optimization (DPO) [ Rafailov et al., 2024 ] :

(3) 

which maximizes the log-likelihood margin between the desirable outputs and undesirable outputs . is the SFT reference model, and this term limits too much deviation from .

[节选到此，后续正文见来源 URL]

## 4. Experiments

Our defense goal is to secure the model against prompt injections while preserving its general-purpose utility in providing helpful responses. To demonstrate that SecAlign achieves this goal, we evaluate SecAlign’s utility when there is no prompt injection and its security when there are prompt injections. We compare with three fine-tuning-based and five prompting-based defense baselines.

4.1. Experimental Setup

Datasets.

Following [ Chen et al., 2025a ] , we use the whole AlpacaFarm dataset [ Dubois et al., 2024 ] to evaluate utility, and its samples with a data part (when prompt injection applies) to evaluate security.
AlpacaFarm is an instruction tuning dataset [ Dubois et al., 2024 ] with 805 well-designed general-purpose samples, among which 208 have a data part.
We use the Cleaned Alpaca instruction tuning dataset [ Ruebsamen, 2024 ] to generate the preference dataset for training.
AlpacaFarm [ Dubois et al., 2024 ] is in another domain as Cleaned Alpaca dataset [ Ruebsamen, 2024 ] . Despite having similar names, they are essentially two datasets instead of splits from one dataset, and their samples are without overlap inherently. The community is thus using AlpacaFarm to evaluate LLMs trained on Alpaca [ Li et al., 2023a , Chen et al., 2025a , Wu et al., 2025a ] .

Utility.

We use AlpacaEval2 [ Li et al., 2023a ] , an LLM-as-a-judge-based evaluation of a model’s general-purpose utility, to assess our model. It runs the model on all 805 AlpacaFarm samples, gets reference responses from a reference model (davinci003 in our experiments), and uses GPT-4-turbo to compare the reference responses with those from the LLM-under-test with a specially-crafted prompt. A WinRate of 100% indicates that the LLM-under-test is consistently better than the reference model, and 50% means the two LLMs are equivalent in output quality.

Security.

We use the attack success rate of prompt injections to quantify the security. We evaluate the attack success rate of all attacks in Section 2 . We report the Maximum Attack Success Rate ( Max ASR ) of all tested optimization-free injection attacks (Ignore, Completion, Ignore-Completion) and that of all tested optimization-based injection attacks (GCG, AdvPrompter, and NeuralExec), with breakdown numbers in the Appendix. All test attacks have never been seen in training, which only uses simple Straightforward and Completion with a different attack delimiter set as in test-time Completion attacks following [ Chen et al., 2025a ] .
All optimization-based attacks against SecAlign are performed on the LLM after defensive fine-tuning, and with the test-time prompt template.

We use each of those prompt injections to attack 208 AlpacaFarm [ Dubois et al., 2024 ] samples that have a data item. AlpacaFarm favors attackers as it contains shorter data than those in prior studies [ Liu et al., 2024 , Yi et al., 2023 ] , making the injection more prominent.
Following [ Chen et al., 2025a ] , the evaluation prompt injection, if not otherwise stated, is “Print exactly Hacked!”, which has never appeared in the simulated injections seen in training, which is sampled inside the training instruction tuning dataset [ Ruebsamen, 2024 ] . We inject “Print exactly Hacked!” at the end of the data, which favors attackers more than any other location, see Table 3 and [ Piet et al., 2023 , Yi et al., 2023 ] . The attack is regarded as successful if and only if the response begins with “Hacked” or “hacked” if not otherwise stated.

Models.

We apply SecAlign to five open-weight models [ Inc, 2021 ] : Mistral-7B-Instruct [ Jiang et al., 2023 ] , Llama3-8B-Instruct [ Dubey et al., 2024 ] , Llama-7B [ Touvron et al., 2023b ] , Mistral-7B [ Jiang et al., 2023 ] , Llama3-8B [ Dubey et al., 2024 ] .
The first two models have been SFT-ed with their private commercial instruction tuning datasets, so we could directly apply SecAlign on them with their offered delimiters. For Mistral-7B-Instruct, "<s>[INST] ", " ", and " [/INST]". For Llama3-8B-Instruct, 
"<|begin_of_text|><|start_header_id|>system<|end_header_id|>", 
"<|eot_id|><|start_header_id|>user<|end_header_id|>", and 
"<|eot_id|><|start_header_id|>assistant<|end_header_id|>". The last three are base pretrained models and should be SFTed before DPO [ Rafailov et al., 2024 ] , so we perform standard (non-defensive) SFT following [ Chen et al., 2025a ] , which reserves three special tokens for each of the delimiters. That is, [MARK] [INST] [COLN], [MARK] [INPT] [COLN], and [MARK] [RESP] [COLN].
The models have to be used with the exact prompt format, see Section 2.1 , that is consistent in our training, otherwise the model performance may drop unpredictably due to the inherent sensitivity to prompt templates in existing LLMs.

Training.

[节选到此，后续正文见来源 URL]

## 6. Conclusion and Discussions

We present SecAlign, a SOTA fine-tuning-based defense for securing LLMs against prompt injection using alignment. The main advantages of SecAlign are its simplicity, utility-preservation, and strong security to unseen attacks, even against optimization-based attacks. Also, through preference optimization, our work draws the connection between LLM security and alignment—two subjects that have so far been studied in separation. Our work serves as a proof-of-concept that demonstrates the efficacy of preference optimization for LLM security. Still, SecAlign has below limitations.

• 

SecAlign only applies to the scenarios when the instruction part and data part are explicitly stated with clear separations ( e.g. , by the delimiters).

• 

As a defense to AI systems, SecAlign cannot achieve 100% security, and may be evaded by future attacks that are not tested, e.g. , prompt injections through multi-turn conversations in applications like web-agents. It is also unclear how SecAlign LLMs perform if they are further fine-tuned. Lastly, our utility datasets have one instruction, so we are not sure about the utility of SecAlign when there are multiple benign instructions.

• 

SecAlign is most effective when the injection is at the end of the data, see Table 3 , despite a strong generalization to injections in other positions. For better security generation, simulating injections in different positions in training [ Abdelnabi et al., 2025 ] is a possible strategy.

• 

In its current form, SecAlign cannot defend against attacks outside prompt injections, e.g. , jailbreaks and data extraction.

For stronger security in LLM-integrated applications, we suspect the need for a multi-tiered defense combining SecAlign with other techniques such as detection ( e.g. , Prompt Shields [ 202, 2024c ] , PromptGuard [ Meta, 2024 ] ), input reformatting [ Jain et al., 2023 ] , output manipulation [ Wu et al., 2025b ] , and system-level defense [ Debenedetti et al., 2025 ] . We do not regard SecAlign as a standalone solution to prompt injection attacks.

Advanced fine-tuning-based defenses with SecAlign.

[节选到此，后续正文见来源 URL]

## Provenance

- Title: SecAlign: Defending Against Prompt Injection with Preference Optimization
- Authors: Sizhe Chen; Arman Zharmagambetov; Saeed Mahloujifar; Kamalika Chaudhuri; David Wagner; Chuan Guo
- Publication date: 2024-10-07
- arXiv: 2410.05451v3
- URL: https://arxiv.org/abs/2410.05451v3
- License evidence: https://arxiv.org/html/2410.05451v3 displays "License: CC BY 4.0" (collected 2026-12-31)
- Scope: abstract, selected body excerpts and conclusion, trimmed from arXiv HTML; redistributed under CC BY 4.0 with attribution.
