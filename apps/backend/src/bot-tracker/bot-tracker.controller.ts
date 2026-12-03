import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  Put,
  Delete,
  HttpCode,
  HttpStatus,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiResponse,
} from '@nestjs/swagger';
import { BotTrackerService } from './bot-tracker.service';
import { BotTrackerDto } from './dto/bot-tracker.dto';
import { CreateBotTrackerDto } from './dto/create-bot-tracker.dto';
import { Roles } from '../auth/decorators/roles.decorator';

/**
 * Live call activity is polled every 2s per open view (multiple views and calls at once),
 * so these read endpoints need a far higher budget than the global 300/min default.
 */
const LIVE_POLL_THROTTLE = { limit: 3000, ttl: 60_000 };
const MAX_BATCH_PAYEES = 200;

@ApiTags('bot-trackers')
@ApiBearerAuth('jwt-auth')
@Controller('bot-trackers')
export class BotTrackerController {
  constructor(private readonly botTrackerService: BotTrackerService) {}

  /**
   * Create a new tracker record asynchronously
   * Accepts payeeId and callLog in the request body
   */
  @Post()
  @Roles('ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create bot tracker record asynchronously',
    description:
      'Creates a new bot tracker record with payeeId and callLog. The operation is asynchronous and returns immediately.',
  })
  @ApiResponse({
    status: 201,
    description: 'Bot tracker record created successfully',
    schema: {
      example: {
        id: 'tracker-uuid',
        payeeId: 'payee-uuid',
        callLog: 'EVA: Sample line from the call',
        createdAt: '2026-03-25T10:00:00Z',
      },
    },
  })
  async create(@Body() createBotTrackerDto: CreateBotTrackerDto) {
    return this.botTrackerService.create(createBotTrackerDto);
  }

  /**
   * Batched live logs for many payees (dashboard polling). Declared before `:id`.
   */
  @Get('payees')
  @Throttle({ default: LIVE_POLL_THROTTLE })
  @ApiOperation({
    summary: 'Get bot tracker records for multiple payees',
    description:
      'Comma-separated `ids` query. Returns a map of payeeId -> tracker records (most recent first).',
  })
  async findByPayeeIds(@Query('ids') ids?: string) {
    const list = (ids ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id.length <= 120)
      .slice(0, MAX_BATCH_PAYEES);
    return this.botTrackerService.findByPayeeIds(list);
  }

  /**
   * Get all tracker records for a specific payee
   */
  @Get('payee/:payeeId')
  @Throttle({ default: LIVE_POLL_THROTTLE })
  @ApiOperation({
    summary: 'Get bot tracker records by payee ID',
    description:
      'Retrieves all bot tracker records associated with a specific payee, ordered by most recent first.',
  })
  @ApiParam({
    name: 'payeeId',
    description: 'UUID of the payee',
    example: 'payee-uuid-here',
  })
  async findByPayeeId(@Param('payeeId') payeeId: string) {
    return this.botTrackerService.findByPayeeId(payeeId);
  }

  /**
   * Get a specific tracker record by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get bot tracker record by ID',
    description:
      'Retrieves a specific bot tracker record by its unique identifier.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUID of the tracker record',
    example: 'tracker-uuid-here',
  })
  async findById(@Param('id') id: string) {
    return this.botTrackerService.findById(id);
  }

  /**
   * Update a tracker record
   */
  @Put(':id')
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'Update bot tracker record',
    description: 'Updates an existing bot tracker record with new data.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUID of the tracker record',
    example: 'tracker-uuid-here',
  })
  async update(
    @Param('id') id: string,
    @Body() updateBotTrackerDto: Partial<BotTrackerDto>,
  ) {
    return this.botTrackerService.update(id, updateBotTrackerDto);
  }

  /**
   * Delete a tracker record
   */
  @Delete(':id')
  @Roles('ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete bot tracker record',
    description: 'Deletes a specific bot tracker record by its ID.',
  })
  @ApiParam({
    name: 'id',
    description: 'UUID of the tracker record',
    example: 'tracker-uuid-here',
  })
  async delete(@Param('id') id: string) {
    return this.botTrackerService.delete(id);
  }
}
