import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Hydrometric Event Store')
    .setDescription(
      [
        '水雨情时序事件服务。面向雨量站/水位站不稳定网络下的批量补传场景：',
        '',
        '- 原始观测只追加、不可覆盖；更正形成指向前一版本的校正链',
        '- 查询默认返回最新有效版本，可展开完整历史',
        '- 批量写入为逐条独立事务（非整批原子），按 observationId 幂等，断点 token（batchId）支持安全重试',
        '- 时间窗查询使用 (collectedAt, seq) keyset 断点分页，持续写入下不漏项、不重复',
      ].join('\n'),
    )
    .setVersion('1.0.0')
    .build();
  return SwaggerModule.createDocument(app, config);
}
