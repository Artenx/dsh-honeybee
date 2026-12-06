# Implementation Task List：同步正确性修复

- [x] 1. 恢复 direction/schedule/syncNodes 持久化与表单，修复节点双向推送和调度重试
- [x] 2. 持久化会话来源 peer，统一 DSH_HOME/projectKey 并流式发送超大会话文件
- [x] 3. 保护 pending journal 对象，修复 workspace mapping、首次 apply 副作用与计数
- [x] 4. 支持 relay 停止、pending 节点删除重试
- [x] 5. 串行化 peer 更新并校验 contentDigest
- [x] 6. 补充回归测试，运行定向/全量测试、类型检查与构建
- [x] 7. 更新项目文档与规格状态
