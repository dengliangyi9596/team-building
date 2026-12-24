# TiDB migrations

- 文件名格式：`NNNN_description.sql`，按版本号顺序执行。
- 已发布文件不可修改；结构变更新增下一个编号文件。
- 执行入口：`npm run migrate`。
- 应用不会自动执行 DDL，只校验数据库版本。

当前 `0001_initial_schema.sql` 包含首次部署所需的 10 张表。
